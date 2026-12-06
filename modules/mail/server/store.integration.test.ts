import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { sql } from "@desk/db/mail";
import {
  createTestDatabase,
  moduleDb,
  TEST_DATABASE_URL,
  type TestDatabase,
} from "@desk/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeCursor, MailStore, type MessageRow } from "./store.ts";

// 목록 커서 (T9.2). 행 비교 `(date, id) < (...)`가 이전 OR 형태와 같은 결과를 내는지 본다.

const order = (rows: MessageRow[]) =>
  rows
    .toSorted(
      (x, y) => y.date.getTime() - x.date.getTime() || (x.id < y.id ? 1 : x.id > y.id ? -1 : 0),
    )
    .map((r) => r.id);

describe.skipIf(TEST_DATABASE_URL === undefined)("mail list cursor (T9.2)", () => {
  let tdb: TestDatabase;
  let store: MailStore;
  let folders: string[] = [];
  let all: MessageRow[] = [];

  beforeAll(async () => {
    tdb = await createTestDatabase(TEST_DATABASE_URL ?? "");
    store = new MailStore(moduleDb(tdb.db), tmpdir());
    const accountId = randomUUID();
    await tdb.db.execute(
      sql`insert into connected_accounts (id, kind, label) values (${accountId}, 'imap', 't')`,
    );
    const a = await store.upsertFolder({
      accountId,
      path: "INBOX",
      name: "INBOX",
      delimiter: "/",
      specialUse: "inbox",
    });
    const b = await store.upsertFolder({
      accountId,
      path: "Other",
      name: "Other",
      delimiter: "/",
      specialUse: null,
    });
    folders = [a.id, b.id];
    const base = Date.parse("2026-12-01T00:00:00.000Z");
    all = await store.insertMessages(
      Array.from({ length: 9 }, (_, i) => ({
        accountId,
        folderId: i % 3 === 0 ? b.id : a.id,
        uid: i + 1,
        // 2, 3, 4는 같은 시각 (id로 순서를 정한다)
        date: new Date(base + (i >= 2 && i <= 4 ? 2 : i) * 60_000),
        seen: i % 2 === 1,
      })),
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const collect = async (folderIds: string[], unread?: boolean) => {
    const ids: string[] = [];
    let cursor: ReturnType<typeof decodeCursor> = null;
    for (let guard = 0; guard < 20; guard++) {
      const page = await store.list({
        folderIds,
        limit: 2,
        cursor,
        ...(unread === undefined ? {} : { unread }),
      });
      ids.push(...page.items.map((r) => r.id));
      if (page.next === null) return ids;
      cursor = decodeCursor(page.next);
      expect(cursor).not.toBeNull();
    }
    throw new Error("페이지가 끝나지 않는다");
  };

  it("한 폴더를 끝까지 넘기면 빠짐/중복 없이 최신순이다", async () => {
    const [inbox] = folders;
    expect(await collect([inbox ?? ""])).toEqual(order(all.filter((r) => r.folderId === inbox)));
  });

  it("통합 보기와 안 읽음 필터에서도 같다", async () => {
    expect(await collect(folders)).toEqual(order(all));
    expect(await collect(folders, true)).toEqual(order(all.filter((r) => !r.seen)));
  });
});
