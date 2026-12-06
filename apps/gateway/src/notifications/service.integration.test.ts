import { randomUUID } from "node:crypto";
import { schema } from "@desk/db";
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from "@desk/db/testing";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInlineJobRunner } from "../jobs/queue.ts";
import { NotificationBus } from "./bus.ts";
import { createNotificationService, type NotificationService } from "./service.ts";

describe.skipIf(TEST_DATABASE_URL === undefined)("notification list (T9.2)", () => {
  let tdb: TestDatabase;
  let svc: NotificationService;
  // 최신순 (updated_at desc, id desc). 같은 시각 두 행으로 id 타이브레이크를 확인한다
  const expected: string[] = [];

  beforeAll(async () => {
    tdb = await createTestDatabase(TEST_DATABASE_URL ?? "");
    svc = createNotificationService({
      db: tdb.db,
      logger: pino({ level: "silent" }),
      bus: new NotificationBus(),
      jobs: createInlineJobRunner(),
      push: { send: () => Promise.resolve({ statusCode: 201 }) },
      alwaysBoth: () => Promise.resolve(false),
    });
    const base = Date.parse("2026-12-01T00:00:00.000Z");
    const rows = Array.from({ length: 7 }, (_, i) => ({
      id: randomUUID(),
      category: "test",
      title: `n${i}`,
      // 3과 4는 같은 시각
      updatedAt: new Date(base + (i === 4 ? 3 : i) * 60_000),
      readAt: i % 2 === 0 ? null : new Date(base),
    }));
    await tdb.db.insert(schema.notifications).values(rows);
    expected.push(
      ...rows
        .toSorted(
          (a, b) =>
            b.updatedAt.getTime() - a.updatedAt.getTime() ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        )
        .map((r) => r.id),
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const collect = async (unreadOnly: boolean) => {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = await svc.list({
        unreadOnly,
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      ids.push(...page.items.map((i) => i.id));
      if (page.nextCursor === null) return { ids, unreadCount: page.unreadCount };
      cursor = page.nextCursor;
    }
    throw new Error("페이지가 끝나지 않는다");
  };

  it("커서로 끝까지 넘기면 빠짐/중복 없이 최신순이다", async () => {
    const { ids, unreadCount } = await collect(false);
    expect(ids).toEqual(expected);
    expect(unreadCount).toBe(4);
  });

  it("안 읽은 것만 볼 때도 같은 순서다", async () => {
    const { ids } = await collect(true);
    const unread = await tdb.db.select().from(schema.notifications);
    const unreadIds = new Set(unread.filter((r) => r.readAt === null).map((r) => r.id));
    expect(ids).toEqual(expected.filter((id) => unreadIds.has(id)));
  });

  it("잘못된 커서는 400으로 거부한다", async () => {
    await expect(
      svc.list({ unreadOnly: false, limit: 2, cursor: "not-a-date|x" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      svc.list({ unreadOnly: false, limit: 2, cursor: `2026-12-01T00:00:00.000Z|nope` }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
