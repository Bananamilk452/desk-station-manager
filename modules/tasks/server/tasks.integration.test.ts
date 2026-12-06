import {
  createTestDatabase,
  moduleDb,
  TEST_DATABASE_URL,
  type TestDatabase,
} from "@desk/db/testing";
import { eq, tasks } from "@desk/db/tasks";
import { createFakeCtx, type FakeCtx } from "@desk/module-files/test-ctx";
import type { NotifyInput, ResourceRef } from "@desk/module-sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { taskInputSchema, type TaskInput } from "../shared/types.ts";
import { serverModule } from "./index.ts";
import { TaskError, TaskService, todayIn, addDaysTo } from "./service.ts";

// 할 일 통합 테스트 (T10.2~T10.5, T10.7, T10.10): 실제 Postgres

describe.skipIf(TEST_DATABASE_URL === undefined)("tasks service (DB)", () => {
  let tdb: TestDatabase;
  let ctx: FakeCtx;
  let svc: TaskService;
  const notified: NotifyInput[] = [];
  /** 가짜 항목 제공자: 여기에 있는 것만 "존재" */
  const existing = new Map<string, string>();

  beforeAll(async () => {
    tdb = await createTestDatabase(TEST_DATABASE_URL ?? "");
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query("truncate tasks, task_projects cascade");
    notified.length = 0;
    existing.clear();
    ctx = await createFakeCtx("tasks", {
      db: moduleDb(tdb.db),
      notify: (n) => {
        notified.push(n);
        return Promise.resolve();
      },
    });
    ctx.resources = {
      describe: (ref: ResourceRef) => {
        const title = existing.get(`${ref.kind}:${ref.id}`);
        return Promise.resolve(
          title === undefined ? null : { ref, title, uri: `/app/${ref.kind}?id=${ref.id}` },
        );
      },
      read: () => Promise.resolve(null),
      removed: () => Promise.resolve(),
    };
    svc = new TaskService(ctx);
  });

  const create = (input: TaskInput) => svc.create(taskInputSchema.parse(input));

  it("CRUD와 오늘/예정/전체 보기 (T10.3, T10.6)", async () => {
    const today = todayIn("Asia/Seoul");
    const overdue = await create({ title: "지난 일", dueDate: addDaysTo(today, -2) });
    const todayTask = await create({ title: "오늘 일", dueDate: today, dueTime: "23:59" });
    const later = await create({ title: "다음 주", dueDate: addDaysTo(today, 7) });
    const none = await create({ title: "언젠가", tags: ["집"] });

    const t = await svc.list({ view: "today", limit: 100 });
    expect(t.items.map((x) => x.id)).toEqual([overdue.id, todayTask.id]);
    expect(todayTask.dueAt).not.toBeNull();
    expect(todayTask.tz).toBe("Asia/Seoul");
    expect((await svc.list({ view: "upcoming", limit: 100 })).items.map((x) => x.id)).toEqual([
      later.id,
    ]);
    expect((await svc.list({ view: "all", limit: 100 })).items).toHaveLength(4);
    expect((await svc.list({ view: "all", tag: "집", limit: 100 })).items.map((x) => x.id)).toEqual(
      [none.id],
    );

    const u = await svc.update(none.id, { title: "책 정리", priority: 3 });
    expect(u).toMatchObject({ title: "책 정리", priority: 3 });
    expect((await svc.list({ view: "all", priority: 3, limit: 100 })).items).toHaveLength(1);
    await svc.remove(none.id);
    await expect(svc.row(none.id)).rejects.toBeInstanceOf(TaskError);
  });

  it("하위 작업 깊이 제한과 순환 방지, 부모를 지우면 함께 지운다 (T10.3)", async () => {
    const a = await create({ title: "A" });
    const b = await create({ title: "B", parentId: a.id });
    const c = await create({ title: "C", parentId: b.id });
    await expect(create({ title: "D", parentId: c.id })).rejects.toThrow("3단계");
    await expect(svc.update(a.id, { parentId: c.id })).rejects.toThrow("하위 할 일 아래로");
    const x = await create({ title: "X" });
    const y = await create({ title: "Y", parentId: x.id });
    // Y(자식 있음 X 아래)를 C 아래로 옮기면 깊이 초과
    await expect(svc.update(x.id, { parentId: b.id })).rejects.toThrow("3단계");
    expect((await svc.detail(a.id)).subtasks.map((s) => s.id)).toEqual([b.id]);
    expect((await svc.detail(c.id)).ancestors.map((s) => s.title)).toEqual(["A", "B"]);
    expect(
      (await svc.list({ view: "all", limit: 100 })).items.find((i) => i.id === a.id)?.subtaskCount,
    ).toBe(1);
    const deleted = await svc.remove(a.id);
    expect(deleted.toSorted()).toEqual([a.id, b.id, c.id].toSorted());
    expect((await tdb.db.select().from(tasks).where(eq(tasks.id, c.id))).length).toBe(0);
    expect((await svc.row(y.id)).parentId).toBe(x.id);
  });

  it("반복 할 일을 완료하면 다음 회차를 새로 만들고 완료 기록은 남는다 (T10.4)", async () => {
    const t = await create({
      title: "주간 보고",
      dueDate: "2026-12-07",
      dueTime: "09:00",
      tz: "America/New_York",
      rrule: "FREQ=WEEKLY;BYDAY=MO",
      tags: ["업무"],
    });
    existing.set("mail:m1", "원본 메일");
    await svc.addLink(t.id, { kind: "mail", target: "m1" });
    const r = await svc.complete(t.id);
    expect(r.task.status).toBe("done");
    expect(r.task.completedAt).not.toBeNull();
    expect(r.next).toMatchObject({
      title: "주간 보고",
      status: "todo",
      dueDate: "2026-12-14",
      dueTime: "09:00",
      tz: "America/New_York",
      tags: ["업무"],
      seriesId: t.id,
      linkCount: 1,
    });
    // 같은 할 일을 다시 완료해도 회차가 또 생기지 않는다
    expect((await svc.complete(t.id)).next).toBeNull();
    expect(r.next?.dueAt).toBe("2026-12-14T14:00:00.000Z");
  });

  it("링크: 존재하는 항목만 연결하고, 없어지면 끊김 표시, 항목별 연결된 할 일 (T10.5) 🔒", async () => {
    const t = await create({ title: "회신" });
    await expect(svc.addLink(t.id, { kind: "mail", target: "없는-메일" })).rejects.toThrow(
      "찾을 수 없습니다",
    );
    await expect(
      create({ title: "x", links: [{ kind: "note", target: "/없음.md" }] }),
    ).rejects.toThrow("연결할 항목을 찾을 수 없습니다");
    existing.set("note:/Notes/a.md", "회의록");
    const link = await svc.addLink(t.id, { kind: "note", target: "/Notes/a.md" });
    expect(link).toMatchObject({ title: "회의록", broken: false, uri: "/app/note?id=/Notes/a.md" });
    expect((await svc.linkedTo("note", "/Notes/a.md")).map((x) => x.id)).toEqual([t.id]);
    existing.clear();
    const d = await svc.detail(t.id);
    expect(d.links[0]).toMatchObject({ broken: true, uri: null, title: "회의록" });
  });

  it("칸반 이동: 사이에 넣기, 완료 열로 옮기면 완료 (T10.7)", async () => {
    const a = await create({ title: "A" });
    const b = await create({ title: "B" });
    const c = await create({ title: "C" });
    await svc.move(c.id, { afterId: a.id, beforeId: b.id, status: "doing" });
    const all = await svc.list({ view: "board", limit: 100 });
    expect(all.items.map((x) => x.title)).toEqual(["A", "C", "B"]);
    expect(all.items.find((x) => x.id === c.id)?.status).toBe("doing");
    const moved = await svc.move(b.id, { status: "done" });
    expect(moved.status).toBe("done");
    expect(moved.completedAt).not.toBeNull();
  });

  it("마감 알림은 한 번만, 완료/미루기 액션, 마감을 바꾸면 다시 예약 (T10.10)", async () => {
    await serverModule.init?.(ctx);
    const t = await create({
      title: "약 먹기",
      dueDate: addDaysTo(todayIn("Asia/Seoul"), 1),
      dueTime: "08:00",
    });
    expect(t.remindAt).not.toBeNull();
    expect(ctx.jobsSent.some((j) => j.name === "due" && j.data["taskId"] === t.id)).toBe(true);
    // 알림 시각이 된 것처럼 당긴다
    const past = new Date(Date.now() - 1000);
    await tdb.db.update(tasks).set({ remindAt: past }).where(eq(tasks.id, t.id));
    expect(await svc.fire(t.id, past.toISOString())).toBe(true);
    expect(await svc.fire(t.id, past.toISOString())).toBe(false);
    expect(await svc.sweepReminders()).toBe(0);
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({
      category: "tasks.due",
      tag: `tasks.due:${t.id}`,
      link: `/app/tasks?task=${t.id}`,
      actions: [
        { id: "complete", title: "완료" },
        { id: "snooze", title: "내일로 미루기" },
      ],
    });

    const handler = ctx.actionHandlers.get("tasks.due");
    await handler?.({
      notificationId: "n",
      actionId: "snooze",
      tag: `tasks.due:${t.id}`,
      link: null,
    });
    const snoozed = await svc.row(t.id);
    expect(snoozed.dueDate).toBe(addDaysTo(todayIn("Asia/Seoul"), 1));
    expect(snoozed.remindedAt).toBeNull();
    await handler?.({
      notificationId: "n",
      actionId: "complete",
      tag: `tasks.due:${t.id}`,
      link: null,
    });
    expect((await svc.row(t.id)).status).toBe("done");
    expect((await svc.row(t.id)).remindAt).toBeNull();
  });

  it("검색 커넥터는 제목/태그/프로젝트를 문서로 만든다 (T10.13)", async () => {
    const p = await svc.createProject({ name: "분기보고", color: "#e05a8a" });
    const t = await create({
      title: "자료 모으기",
      tags: ["업무"],
      projectId: p.id,
      notes: "엑셀 정리",
    });
    const conn = serverModule.searchSources?.(ctx)[0]?.connector;
    const ids: string[] = [];
    for await (const batch of conn?.scan() ?? []) ids.push(...batch);
    expect(ids).toContain(t.id);
    const [doc] = (await conn?.load([t.id])) ?? [];
    expect(doc).toMatchObject({ title: "자료 모으기", uri: `/app/tasks?task=${t.id}` });
    expect(doc?.body).toContain("#업무");
    expect(doc?.body).toContain("+분기보고");
    expect(ctx.searchCalls.some((c) => c.source === "task" && c.ids.includes(t.id))).toBe(true);
  });
});
