import { randomUUID } from "node:crypto";
import { parseWall, utcToWall, wallToUtc } from "@desk/module-calendar/time";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  taskLinks,
  taskProjects,
  tasks,
} from "@desk/db/tasks";
import type { ModuleContext } from "@desk/module-sdk/server";
import { manifest, type TasksSettings } from "../manifest.ts";
import {
  isLinkKind,
  MAX_TASK_DEPTH,
  toStatus,
  type LinkInput,
  type LinkKind,
  type Project,
  type TaskDetail,
  type TaskInputParsed,
  type TaskItem,
  type TaskLink,
  type TaskList,
  type TaskPatchParsed,
  type TaskStatus,
  type TaskView,
} from "../shared/types.ts";
import { nextOccurrence, parseRrule, RecurrenceError } from "./recurrence.ts";

// 할 일 서비스 (SPEC 7.16, T10.2~T10.5, T10.10, ADR 043)

export type TaskRow = typeof tasks.$inferSelect;
type NewTask = typeof tasks.$inferInsert;

export class TaskError extends Error {
  override name = "TaskError";
  readonly code: "not_found" | "invalid" | "conflict";
  constructor(code: TaskError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN: TaskStatus[] = ["todo", "doing"];
const POSITION_STEP = 1024;
export const DUE_JOB = "due";
export const REMINDER_SWEEP_JOB = "reminder-sweep";

const p2 = (n: number) => String(n).padStart(2, "0");

/** 그 시간대의 오늘 (`YYYY-MM-DD`) */
export function todayIn(tz: string, now = Date.now()): string {
  const w = utcToWall(now, tz);
  return `${w.y}-${p2(w.m)}-${p2(w.d)}`;
}

export function addDaysTo(date: string, days: number): string {
  const w = parseWall(date);
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + days));
  return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}`;
}

/** 시각이 있는 마감의 UTC (벽시계 + 시간대, 일광절약시간 처리는 calendar의 wallToUtc) */
export function dueAtOf(dueDate: string | null, dueTime: string | null, tz: string): Date | null {
  if (dueDate === null || dueTime === null) return null;
  return new Date(wallToUtc(parseWall(`${dueDate}T${dueTime}`), tz));
}

/** 알림 시각. 지난 시각이면 null (만들 때 오래된 마감을 한꺼번에 알리지 않는다) */
export function remindAtOf(
  t: Pick<TaskRow, "status" | "dueDate" | "dueTime" | "tz" | "reminder">,
  s: Pick<TasksSettings, "remindersEnabled" | "defaultReminder" | "dateOnlyTime">,
  ownerTz: string,
  now = Date.now(),
): Date | null {
  if (!s.remindersEnabled || t.dueDate === null || t.reminder === -1) return null;
  if (t.status !== "todo" && t.status !== "doing") return null;
  const timed = t.dueTime !== null;
  const minutes = t.reminder ?? (timed ? s.defaultReminder : 0);
  const base = timed
    ? wallToUtc(parseWall(`${t.dueDate}T${t.dueTime}`), t.tz ?? ownerTz)
    : wallToUtc(parseWall(`${t.dueDate}T${s.dateOnlyTime}`), ownerTz);
  const at = base - minutes * 60_000;
  return at <= now - 60_000 ? null : new Date(at);
}

function iso(d: Date | null): string | null {
  return d === null ? null : d.toISOString();
}

function toItem(r: TaskRow, c?: { sub: number; done: number; links: number }): TaskItem {
  const status = toStatus(r.status);
  return {
    id: r.id,
    title: r.title,
    notes: r.notes,
    status,
    priority: r.priority,
    dueDate: r.dueDate,
    dueTime: r.dueTime,
    tz: r.tz,
    dueAt: iso(r.dueAt),
    startDate: r.startDate,
    projectId: r.projectId,
    tags: r.tags,
    parentId: r.parentId,
    position: r.position,
    rrule: r.rrule,
    repeatFrom: r.repeatFrom === "completed" ? "completed" : "due",
    seriesId: r.seriesId,
    reminder: r.reminder,
    remindAt: iso(r.remindAt),
    completedAt: iso(r.completedAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    subtaskCount: c?.sub ?? 0,
    subtaskDone: c?.done ?? 0,
    linkCount: c?.links ?? 0,
  };
}

export class TaskService {
  readonly ctx: ModuleContext;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
  }

  get db() {
    return this.ctx.db;
  }

  async settings(): Promise<TasksSettings> {
    const parsed = manifest.settings.schema.safeParse(await this.ctx.getSettings());
    return parsed.success ? parsed.data : manifest.settings.schema.parse({});
  }

  async today(): Promise<string> {
    return todayIn(await this.ctx.timezone());
  }

  // ── 읽기 ──

  async row(id: string): Promise<TaskRow> {
    if (!UUID.test(id)) throw new TaskError("not_found", "할 일을 찾을 수 없습니다");
    const [r] = await this.db.select().from(tasks).where(eq(tasks.id, id));
    if (r === undefined) throw new TaskError("not_found", "할 일을 찾을 수 없습니다");
    return r;
  }

  async #counts(ids: string[]) {
    const out = new Map<string, { sub: number; done: number; links: number }>();
    if (ids.length === 0) return out;
    const subs = await this.db
      .select({
        parentId: tasks.parentId,
        n: count(),
        done: sql<number>`count(*) filter (where ${tasks.status} = 'done')::int`,
      })
      .from(tasks)
      .where(and(inArray(tasks.parentId, ids), ne(tasks.status, "cancelled")))
      .groupBy(tasks.parentId);
    const links = await this.db
      .select({ taskId: taskLinks.taskId, n: count() })
      .from(taskLinks)
      .where(inArray(taskLinks.taskId, ids))
      .groupBy(taskLinks.taskId);
    for (const id of ids) out.set(id, { sub: 0, done: 0, links: 0 });
    for (const s of subs) {
      const e = s.parentId === null ? undefined : out.get(s.parentId);
      if (e !== undefined) {
        e.sub = s.n;
        e.done = s.done;
      }
    }
    for (const l of links) {
      const e = out.get(l.taskId);
      if (e !== undefined) e.links = l.n;
    }
    return out;
  }

  async items(rows: TaskRow[]): Promise<TaskItem[]> {
    const c = await this.#counts(rows.map((r) => r.id));
    return rows.map((r) => toItem(r, c.get(r.id)));
  }

  async item(id: string): Promise<TaskItem> {
    const [it] = await this.items([await this.row(id)]);
    if (it === undefined) throw new TaskError("not_found", "할 일을 찾을 수 없습니다");
    return it;
  }

  async list(q: {
    view: TaskView;
    project?: string | undefined;
    tag?: string | undefined;
    priority?: number | undefined;
    status?: TaskStatus[] | undefined;
    q?: string | undefined;
    limit: number;
  }): Promise<TaskList> {
    const today = await this.today();
    const conds = [];
    let order;
    switch (q.view) {
      case "today":
        conds.push(inArray(tasks.status, OPEN), lte(tasks.dueDate, today));
        order = [asc(tasks.dueDate), asc(tasks.dueTime), desc(tasks.priority), asc(tasks.position)];
        break;
      case "upcoming":
        conds.push(inArray(tasks.status, OPEN), gt(tasks.dueDate, today));
        order = [asc(tasks.dueDate), asc(tasks.dueTime), desc(tasks.priority), asc(tasks.position)];
        break;
      case "board":
        conds.push(
          isNull(tasks.parentId),
          or(
            inArray(tasks.status, OPEN),
            and(
              eq(tasks.status, "done"),
              gte(tasks.completedAt, new Date(Date.now() - 14 * 86_400_000)),
            ),
          ),
        );
        order = [asc(tasks.position)];
        break;
      case "done":
        conds.push(inArray(tasks.status, ["done", "cancelled"]));
        order = [desc(tasks.completedAt), desc(tasks.updatedAt)];
        break;
      default:
        conds.push(isNull(tasks.parentId), inArray(tasks.status, q.status ?? OPEN));
        order = [asc(tasks.position)];
    }
    if (q.project === "none") conds.push(isNull(tasks.projectId));
    else if (q.project !== undefined) conds.push(eq(tasks.projectId, q.project));
    if (q.tag !== undefined) conds.push(sql`${tasks.tags} @> ${JSON.stringify([q.tag])}::jsonb`);
    if (q.priority !== undefined && q.priority > 0) conds.push(gte(tasks.priority, q.priority));
    if (q.q !== undefined && q.q !== "") {
      const like = `%${q.q.replace(/[\\%_]/g, "\\$&")}%`;
      conds.push(or(ilike(tasks.title, like), ilike(tasks.notes, like)));
    }
    const rows = await this.db
      .select()
      .from(tasks)
      .where(and(...conds))
      .orderBy(...order)
      .limit(q.limit);
    return { items: await this.items(rows), today };
  }

  async #ancestors(r: TaskRow): Promise<Array<{ id: string; title: string }>> {
    const out: Array<{ id: string; title: string }> = [];
    let parent = r.parentId;
    for (let i = 0; parent !== null && i < MAX_TASK_DEPTH + 1; i++) {
      const [p] = await this.db.select().from(tasks).where(eq(tasks.id, parent));
      if (p === undefined) break;
      out.unshift({ id: p.id, title: p.title });
      parent = p.parentId;
    }
    return out;
  }

  async detail(id: string): Promise<TaskDetail> {
    const r = await this.row(id);
    const subs = await this.db
      .select()
      .from(tasks)
      .where(eq(tasks.parentId, r.id))
      .orderBy(asc(tasks.position));
    const [item] = await this.items([r]);
    if (item === undefined) throw new TaskError("not_found", "할 일을 찾을 수 없습니다");
    return {
      ...item,
      subtasks: await this.items(subs),
      links: await this.checkLinks(r.id),
      ancestors: await this.#ancestors(r),
    };
  }

  // ── 쓰기 ──

  /** 부모의 깊이 (최상위 = 1) */
  async #depthOf(id: string): Promise<number> {
    let depth = 0;
    let cur: string | null = id;
    while (cur !== null && depth <= MAX_TASK_DEPTH + 1) {
      const [p] = await this.db
        .select({ parentId: tasks.parentId })
        .from(tasks)
        .where(eq(tasks.id, cur));
      if (p === undefined) throw new TaskError("not_found", "상위 할 일을 찾을 수 없습니다");
      depth++;
      cur = p.parentId;
    }
    return depth;
  }

  /** 이 할 일 아래로 몇 단계가 있는가 (자신 = 1) */
  async #height(id: string): Promise<number> {
    let level = [id];
    let h = 0;
    while (level.length > 0 && h <= MAX_TASK_DEPTH + 1) {
      h++;
      const kids = await this.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(inArray(tasks.parentId, level));
      level = kids.map((k) => k.id);
    }
    return h;
  }

  async #checkParent(parentId: string | null, selfId: string | null): Promise<void> {
    if (parentId === null) return;
    if (parentId === selfId)
      throw new TaskError("invalid", "자기 자신을 상위 할 일로 둘 수 없습니다");
    // 자기 하위로 옮기면 순환이 생긴다
    let cur: string | null = parentId;
    for (let i = 0; cur !== null && i <= MAX_TASK_DEPTH + 1; i++) {
      if (cur === selfId) throw new TaskError("invalid", "하위 할 일 아래로 옮길 수 없습니다");
      const [p] = await this.db
        .select({ parentId: tasks.parentId })
        .from(tasks)
        .where(eq(tasks.id, cur));
      cur = p?.parentId ?? null;
    }
    const depth = await this.#depthOf(parentId);
    const height = selfId === null ? 1 : await this.#height(selfId);
    if (depth + height > MAX_TASK_DEPTH)
      throw new TaskError("invalid", `하위 작업은 ${MAX_TASK_DEPTH}단계까지 만들 수 있습니다`);
  }

  async #checkProject(projectId: string | null): Promise<void> {
    if (projectId === null) return;
    const [p] = await this.db
      .select({ id: taskProjects.id })
      .from(taskProjects)
      .where(eq(taskProjects.id, projectId));
    if (p === undefined) throw new TaskError("invalid", "프로젝트를 찾을 수 없습니다");
  }

  #checkRrule(rrule: string | null, dueDate: string | null): void {
    if (rrule === null) return;
    if (dueDate === null) throw new TaskError("invalid", "반복하려면 마감 날짜가 있어야 합니다");
    try {
      parseRrule(rrule);
    } catch (err) {
      if (err instanceof RecurrenceError) throw new TaskError("invalid", err.message);
      throw err;
    }
  }

  async #endPosition(): Promise<number> {
    const [r] = await this.db
      .select({ max: sql<number | null>`max(${tasks.position})` })
      .from(tasks);
    return (r?.max ?? 0) + POSITION_STEP;
  }

  /** 마감/알림 계산 값을 채운다 */
  async #derived(t: {
    status: string;
    dueDate: string | null;
    dueTime: string | null;
    tz: string | null;
    reminder: number | null;
  }): Promise<{ tz: string | null; dueAt: Date | null; remindAt: Date | null }> {
    const ownerTz = await this.ctx.timezone();
    const tz = t.dueTime === null ? null : (t.tz ?? ownerTz);
    const dueTime = t.dueDate === null ? null : t.dueTime;
    return {
      tz,
      dueAt: dueAtOf(t.dueDate, dueTime, tz ?? ownerTz),
      remindAt: remindAtOf(
        { status: t.status, dueDate: t.dueDate, dueTime, tz, reminder: t.reminder },
        await this.settings(),
        ownerTz,
      ),
    };
  }

  async #schedule(r: TaskRow): Promise<void> {
    if (r.remindAt === null || r.remindedAt !== null) return;
    await this.ctx.jobs.enqueue(
      DUE_JOB,
      { taskId: r.id, at: r.remindAt.toISOString() },
      { startAfter: r.remindAt, singletonKey: `${r.id}:${r.remindAt.getTime()}` },
    );
  }

  #changed(ids: string[]): void {
    this.ctx.publish("changed", { ids });
    void this.ctx.search.changed("task", ids).catch(() => undefined);
  }

  async create(input: TaskInputParsed): Promise<TaskItem> {
    await this.#checkParent(input.parentId, null);
    await this.#checkProject(input.projectId);
    if (input.dueDate === null && input.dueTime !== null)
      throw new TaskError("invalid", "시각만 있고 날짜가 없습니다");
    this.#checkRrule(input.rrule, input.dueDate);
    // 링크는 만들기 전에 모두 확인한다 (하나라도 없으면 만들지 않는다)
    const links = await Promise.all(input.links.map((l) => this.#resolveLink(l)));
    const d = await this.#derived(input);
    const id = randomUUID();
    const done = input.status === "done" || input.status === "cancelled";
    const values: NewTask = {
      id,
      title: input.title,
      notes: input.notes,
      status: input.status,
      priority: input.priority,
      dueDate: input.dueDate,
      dueTime: input.dueDate === null ? null : input.dueTime,
      tz: d.tz,
      dueAt: d.dueAt,
      startDate: input.startDate,
      projectId: input.projectId,
      tags: [...new Set(input.tags)],
      parentId: input.parentId,
      position: await this.#endPosition(),
      rrule: input.rrule,
      repeatFrom: input.repeatFrom,
      seriesStart:
        input.rrule === null || input.dueDate === null
          ? null
          : input.dueTime === null
            ? input.dueDate
            : `${input.dueDate}T${input.dueTime}`,
      seriesId: input.rrule === null ? null : id,
      reminder: input.reminder,
      remindAt: d.remindAt,
      completedAt: done ? new Date() : null,
    };
    const [r] = await this.db.insert(tasks).values(values).returning();
    if (r === undefined) throw new Error("task insert failed");
    if (links.length > 0)
      await this.db
        .insert(taskLinks)
        .values(links.map((l) => ({ taskId: id, ...l })))
        .onConflictDoNothing();
    await this.#schedule(r);
    this.#changed([id]);
    return this.item(id);
  }

  async update(id: string, patch: TaskPatchParsed): Promise<TaskItem> {
    const cur = await this.row(id);
    if (patch.parentId !== undefined && patch.parentId !== cur.parentId)
      await this.#checkParent(patch.parentId, id);
    if (patch.projectId !== undefined) await this.#checkProject(patch.projectId);
    // 완료로 바꾸는 것은 complete()로 (반복 회차를 만들어야 한다)
    if (patch.status === "done" && cur.status !== "done") {
      const rest = { ...patch };
      delete rest.status;
      if (Object.keys(rest).length > 0) await this.update(id, rest);
      return (await this.complete(id)).task;
    }
    const next = {
      status: patch.status ?? cur.status,
      dueDate: patch.dueDate === undefined ? cur.dueDate : patch.dueDate,
      dueTime: patch.dueTime === undefined ? cur.dueTime : patch.dueTime,
      tz: patch.tz === undefined ? cur.tz : patch.tz,
      reminder: patch.reminder === undefined ? cur.reminder : patch.reminder,
      rrule: patch.rrule === undefined ? cur.rrule : patch.rrule,
    };
    if (next.dueDate === null) next.dueTime = null;
    this.#checkRrule(next.rrule, next.dueDate);
    const d = await this.#derived(next);
    const dueChanged =
      next.dueDate !== cur.dueDate || next.dueTime !== cur.dueTime || d.tz !== cur.tz;
    const remindChanged = (d.remindAt?.getTime() ?? null) !== (cur.remindAt?.getTime() ?? null);
    const set: Partial<NewTask> = {
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.notes === undefined ? {} : { notes: patch.notes }),
      ...(patch.priority === undefined ? {} : { priority: patch.priority }),
      ...(patch.startDate === undefined ? {} : { startDate: patch.startDate }),
      ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
      ...(patch.tags === undefined ? {} : { tags: [...new Set(patch.tags)] }),
      ...(patch.parentId === undefined ? {} : { parentId: patch.parentId }),
      ...(patch.repeatFrom === undefined ? {} : { repeatFrom: patch.repeatFrom }),
      status: next.status,
      dueDate: next.dueDate,
      dueTime: next.dueTime,
      tz: d.tz,
      dueAt: d.dueAt,
      reminder: next.reminder,
      rrule: next.rrule,
      remindAt: d.remindAt,
      updatedAt: new Date(),
    };
    if (remindChanged) set.remindedAt = null;
    if (next.rrule !== cur.rrule || (dueChanged && next.rrule !== null)) {
      // 규칙이나 마감을 바꾸면 이 회차부터 새로 센다
      set.seriesStart =
        next.rrule === null || next.dueDate === null
          ? null
          : next.dueTime === null
            ? next.dueDate
            : `${next.dueDate}T${next.dueTime}`;
      set.seriesId = next.rrule === null ? cur.seriesId : (cur.seriesId ?? cur.id);
    }
    if (next.status === "cancelled" && cur.status !== "cancelled") set.completedAt = new Date();
    if ((next.status === "todo" || next.status === "doing") && cur.completedAt !== null)
      set.completedAt = null;
    const [r] = await this.db.update(tasks).set(set).where(eq(tasks.id, id)).returning();
    if (r === undefined) throw new TaskError("not_found", "할 일을 찾을 수 없습니다");
    if (remindChanged) await this.#schedule(r);
    this.#changed([id]);
    return this.item(id);
  }

  /** 하위 작업까지 지운다. 지운 ID 목록 */
  async remove(id: string): Promise<string[]> {
    await this.row(id);
    const ids: string[] = [];
    let level = [id];
    while (level.length > 0 && ids.length < 10_000) {
      ids.push(...level);
      const kids = await this.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(inArray(tasks.parentId, level));
      level = kids.map((k) => k.id);
    }
    await this.db.delete(tasks).where(eq(tasks.id, id));
    this.#changed(ids);
    return ids;
  }

  /** 완료. 반복이면 다음 회차를 새 행으로 만든다 (완료한 회차는 기록으로 남는다) */
  async complete(id: string): Promise<{ task: TaskItem; next: TaskItem | null }> {
    const cur = await this.row(id);
    if (cur.status === "done") return { task: await this.item(id), next: null };
    const now = new Date();
    const result = await this.db.transaction(async (tx) => {
      const [done] = await tx
        .update(tasks)
        .set({
          status: "done",
          completedAt: now,
          remindAt: null,
          updatedAt: now,
          ...(cur.rrule === null ? {} : { seriesId: cur.seriesId ?? cur.id }),
        })
        .where(and(eq(tasks.id, id), ne(tasks.status, "done")))
        .returning();
      if (done === undefined || cur.rrule === null || cur.dueDate === null) return null;
      const ownerTz = await this.ctx.timezone();
      const tz = cur.tz ?? ownerTz;
      const occ = nextOccurrence({
        rrule: cur.rrule,
        repeatFrom: cur.repeatFrom === "completed" ? "completed" : "due",
        seriesStart: cur.seriesStart,
        current: { date: cur.dueDate, time: cur.dueTime },
        completedOn: todayIn(tz, now.getTime()),
      });
      if (occ === null) return null;
      const nextRow = {
        status: "todo",
        dueDate: occ.due.date,
        dueTime: occ.due.time,
        tz: occ.due.time === null ? null : tz,
        reminder: cur.reminder,
      };
      const d = await this.#derived(nextRow);
      const newId = randomUUID();
      const [n] = await tx
        .insert(tasks)
        .values({
          id: newId,
          title: cur.title,
          notes: cur.notes,
          status: "todo",
          priority: cur.priority,
          dueDate: occ.due.date,
          dueTime: occ.due.time,
          tz: d.tz,
          dueAt: d.dueAt,
          startDate: null,
          projectId: cur.projectId,
          tags: cur.tags,
          parentId: cur.parentId,
          position: cur.position,
          rrule: occ.rrule,
          repeatFrom: cur.repeatFrom,
          seriesStart: occ.seriesStart,
          seriesId: cur.seriesId ?? cur.id,
          reminder: cur.reminder,
          remindAt: d.remindAt,
        })
        .returning();
      // 링크도 다음 회차로 잇는다
      const links = await tx.select().from(taskLinks).where(eq(taskLinks.taskId, id));
      if (links.length > 0)
        await tx
          .insert(taskLinks)
          .values(
            links.map((l) => ({ taskId: newId, kind: l.kind, target: l.target, title: l.title })),
          );
      return n ?? null;
    });
    if (result !== null) await this.#schedule(result);
    this.#changed(result === null ? [id] : [id, result.id]);
    return { task: await this.item(id), next: result === null ? null : await this.item(result.id) };
  }

  async reopen(id: string): Promise<TaskItem> {
    return this.update(id, { status: "todo" });
  }

  /** 순서/상태 변경 (칸반 드래그, T10.7). 완료 열로 옮기면 complete()와 같다 */
  async move(
    id: string,
    input: {
      status?: TaskStatus | undefined;
      afterId?: string | null | undefined;
      beforeId?: string | null | undefined;
    },
  ): Promise<TaskItem> {
    const cur = await this.row(id);
    const pos = async (other: string | null | undefined) => {
      if (other === null || other === undefined || other === id) return null;
      const [r] = await this.db
        .select({ position: tasks.position })
        .from(tasks)
        .where(eq(tasks.id, other));
      return r?.position ?? null;
    };
    let after = await pos(input.afterId);
    let before = await pos(input.beforeId);
    if (after !== null && before !== null && before - after < 1e-6) {
      await this.#renumber();
      after = await pos(input.afterId);
      before = await pos(input.beforeId);
    }
    const position =
      after !== null && before !== null
        ? (after + before) / 2
        : after !== null
          ? after + POSITION_STEP
          : before !== null
            ? before - POSITION_STEP
            : cur.position;
    await this.db.update(tasks).set({ position, updatedAt: new Date() }).where(eq(tasks.id, id));
    if (input.status !== undefined && input.status !== cur.status) {
      if (input.status === "done") return (await this.complete(id)).task;
      return this.update(id, { status: input.status });
    }
    this.#changed([id]);
    return this.item(id);
  }

  async #renumber(): Promise<void> {
    await this.db.execute(sql`
      update ${tasks} set position = sub.rn * ${POSITION_STEP}
      from (select id, row_number() over (order by position, created_at) as rn from ${tasks}) sub
      where ${tasks.id} = sub.id`);
  }

  /** "내일로 미루기" (알림 액션): 마감을 내일(같은 시각)로 */
  async snooze(id: string): Promise<TaskItem> {
    const cur = await this.row(id);
    const tomorrow = addDaysTo(await this.today(), 1);
    return this.update(id, { dueDate: tomorrow, dueTime: cur.dueTime });
  }

  // ── 링크 (T10.5) 🔒 식별자는 각 모듈의 제공자가 검증한다 ──

  async #resolveLink(l: LinkInput): Promise<{ kind: LinkKind; target: string; title: string }> {
    const info = await this.ctx.resources.describe({ kind: l.kind, id: l.target });
    if (info === null) throw new TaskError("invalid", "연결할 항목을 찾을 수 없습니다");
    return { kind: l.kind, target: info.ref.id, title: info.title.slice(0, 300) };
  }

  async addLink(id: string, l: LinkInput): Promise<TaskLink> {
    await this.row(id);
    const v = await this.#resolveLink(l);
    await this.db
      .insert(taskLinks)
      .values({ taskId: id, ...v, checkedAt: new Date() })
      .onConflictDoUpdate({
        target: [taskLinks.taskId, taskLinks.kind, taskLinks.target],
        set: { title: v.title, broken: false, checkedAt: new Date() },
      });
    this.#changed([id]);
    const links = await this.checkLinks(id);
    const hit = links.find((x) => x.kind === v.kind && x.target === v.target);
    if (hit === undefined) throw new Error("link insert failed");
    return hit;
  }

  async removeLink(id: string, linkId: string): Promise<void> {
    const res = await this.db
      .delete(taskLinks)
      .where(and(eq(taskLinks.taskId, id), eq(taskLinks.id, linkId)))
      .returning({ id: taskLinks.id });
    if (res.length === 0) throw new TaskError("not_found", "링크를 찾을 수 없습니다");
    this.#changed([id]);
  }

  /** 링크 대상을 다시 확인해 끊긴 링크를 표시한다 */
  async checkLinks(id: string): Promise<TaskLink[]> {
    const rows = await this.db
      .select()
      .from(taskLinks)
      .where(eq(taskLinks.taskId, id))
      .orderBy(asc(taskLinks.createdAt));
    const valid = rows.filter((l): l is typeof l & { kind: LinkKind } => isLinkKind(l.kind));
    return Promise.all(
      valid.map(async (l) => {
        const kind = l.kind;
        const info = await this.ctx.resources.describe({ kind, id: l.target });
        const broken = info === null;
        if (broken !== l.broken || (info !== null && info.title !== l.title))
          await this.db
            .update(taskLinks)
            .set({ broken, checkedAt: new Date(), ...(info === null ? {} : { title: info.title }) })
            .where(eq(taskLinks.id, l.id));
        return {
          id: l.id,
          kind,
          target: l.target,
          title: info?.title ?? l.title,
          broken,
          uri: info?.uri ?? null,
        };
      }),
    );
  }

  /** 이 항목에 연결된 할 일 (메일/메모/일정/파일 화면용) */
  async linkedTo(kind: LinkKind, target: string): Promise<TaskItem[]> {
    const rows = await this.db
      .select({ t: tasks })
      .from(taskLinks)
      .innerJoin(tasks, eq(taskLinks.taskId, tasks.id))
      .where(
        and(eq(taskLinks.kind, kind), eq(taskLinks.target, target), ne(tasks.status, "cancelled")),
      )
      .orderBy(asc(tasks.status), asc(tasks.dueDate))
      .limit(50);
    return this.items(rows.map((r) => r.t));
  }

  /** 캘린더 마감 레이어 (T10.9): 마감이 [from, to) 날짜 안인 할 일 */
  async dueBetween(from: string, to: string): Promise<TaskItem[]> {
    const rows = await this.db
      .select()
      .from(tasks)
      .where(
        and(gte(tasks.dueDate, from), sql`${tasks.dueDate} < ${to}`, ne(tasks.status, "cancelled")),
      )
      .orderBy(asc(tasks.dueDate), asc(tasks.dueTime))
      .limit(1000);
    return this.items(rows);
  }

  // ── 프로젝트/태그 ──

  async projects(): Promise<Project[]> {
    const rows = await this.db.select().from(taskProjects).orderBy(asc(taskProjects.position));
    const counts = await this.db
      .select({ projectId: tasks.projectId, n: count() })
      .from(tasks)
      .where(inArray(tasks.status, OPEN))
      .groupBy(tasks.projectId);
    const byId = new Map(counts.map((c) => [c.projectId, c.n]));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      position: r.position,
      archived: r.archived,
      openCount: byId.get(r.id) ?? 0,
    }));
  }

  async createProject(input: { name: string; color: string }): Promise<Project> {
    const [max] = await this.db
      .select({ max: sql<number | null>`max(${taskProjects.position})` })
      .from(taskProjects);
    const [r] = await this.db
      .insert(taskProjects)
      .values({ name: input.name, color: input.color, position: (max?.max ?? 0) + POSITION_STEP })
      .returning();
    if (r === undefined) throw new Error("project insert failed");
    this.ctx.publish("changed", { ids: [] });
    return { ...r, openCount: 0 };
  }

  async updateProject(
    id: string,
    patch: {
      name?: string | undefined;
      color?: string | undefined;
      archived?: boolean | undefined;
    },
  ): Promise<void> {
    const res = await this.db
      .update(taskProjects)
      .set({
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.color === undefined ? {} : { color: patch.color }),
        ...(patch.archived === undefined ? {} : { archived: patch.archived }),
      })
      .where(eq(taskProjects.id, id))
      .returning({ id: taskProjects.id });
    if (res.length === 0) throw new TaskError("not_found", "프로젝트를 찾을 수 없습니다");
    this.ctx.publish("changed", { ids: [] });
  }

  /** 프로젝트만 지운다 (할 일은 "프로젝트 없음"으로) */
  async removeProject(id: string): Promise<void> {
    const res = await this.db
      .delete(taskProjects)
      .where(eq(taskProjects.id, id))
      .returning({ id: taskProjects.id });
    if (res.length === 0) throw new TaskError("not_found", "프로젝트를 찾을 수 없습니다");
    this.ctx.publish("changed", { ids: [] });
  }

  async tags(): Promise<string[]> {
    const rows = await this.db.execute<{ tag: string }>(
      sql`select distinct jsonb_array_elements_text(${tasks.tags}) as tag from ${tasks} where ${tasks.status} in ('todo', 'doing') order by 1 limit 500`,
    );
    return rows.rows.map((r) => r.tag);
  }

  // ── 마감 알림 (T10.10) ──

  /** 알림 시각이 된 할 일 하나를 알린다. 같은 회차는 한 번만 (원자적 표시) */
  async fire(taskId: string, at: string | null): Promise<boolean> {
    const conds = [
      eq(tasks.id, taskId),
      isNull(tasks.remindedAt),
      inArray(tasks.status, OPEN),
      lte(tasks.remindAt, new Date(Date.now() + 5_000)),
    ];
    if (at !== null) conds.push(eq(tasks.remindAt, new Date(at)));
    const [r] = await this.db
      .update(tasks)
      .set({ remindedAt: new Date() })
      .where(and(...conds))
      .returning();
    if (r === undefined) return false;
    const when =
      r.dueDate === null
        ? ""
        : r.dueTime === null
          ? `${r.dueDate} 마감`
          : `${r.dueDate} ${r.dueTime} 마감`;
    // 자동화 트리거 (SDK v9): 할 일 마감
    this.ctx.automation.emit("tasks.due", {
      data: {
        task: {
          id: r.id,
          title: r.title,
          due: r.dueDate,
          dueTime: r.dueTime,
          priority: r.priority,
          tags: r.tags,
          link: `/app/tasks?task=${r.id}`,
        },
      },
      resource: { kind: "task", id: r.id },
      summary: `할 일 마감: ${r.title}`.slice(0, 200),
    });
    await this.ctx.notify({
      category: "tasks.due",
      title: `할 일: ${r.title}`.slice(0, 200),
      body: when,
      link: `/app/tasks?task=${r.id}`,
      tag: `tasks.due:${r.id}`,
      severity: r.priority >= 4 ? "warning" : "info",
      actions: [
        { id: "complete", title: "완료" },
        { id: "snooze", title: "내일로 미루기" },
      ],
    });
    return true;
  }

  /** 작업 큐 작업을 놓쳤을 때를 위한 보조 확인 (5분마다) */
  async sweepReminders(): Promise<number> {
    const due = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          isNull(tasks.remindedAt),
          inArray(tasks.status, OPEN),
          lte(tasks.remindAt, new Date()),
          gte(tasks.remindAt, new Date(Date.now() - 6 * 3_600_000)),
        ),
      )
      .limit(100);
    let n = 0;
    for (const t of due) if (await this.fire(t.id, null)) n++;
    return n;
  }

  /** 설정(기본 미리 알림 등)이 바뀌면 열린 할 일의 알림 시각을 다시 계산한다 */
  async rescheduleAll(): Promise<void> {
    const rows = await this.db
      .select()
      .from(tasks)
      .where(and(inArray(tasks.status, OPEN), sql`${tasks.dueDate} is not null`));
    for (const r of rows) {
      const d = await this.#derived(r);
      if ((d.remindAt?.getTime() ?? null) === (r.remindAt?.getTime() ?? null)) continue;
      const [u] = await this.db
        .update(tasks)
        .set({ remindAt: d.remindAt, remindedAt: null })
        .where(eq(tasks.id, r.id))
        .returning();
      if (u !== undefined) await this.#schedule(u);
    }
  }
}
