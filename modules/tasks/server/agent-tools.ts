import type { AgentToolDef, ModuleContext, ToolPreview } from "@desk/module-sdk/server";
import { z } from "zod";
import {
  PRIORITY_LABELS,
  rruleSchema,
  STATUS_LABELS,
  tagSchema,
  TIME_RE,
  DATE_RE,
  type TaskItem,
} from "../shared/types.ts";
import { describeRrule } from "../shared/quick-add.ts";
import type { TaskService } from "./service.ts";

// 할 일 에이전트 도구 (T10.12, SPEC 7.16): list_tasks, get_task(read) / create_task, update_task, complete_task
// (write, 미리보기) / delete_task(destructive). 자동화(12단계)도 같은 동작을 쓴다.

const id = z.uuid().describe("할 일 ID (list_tasks 결과의 id)");
const date = z.string().regex(DATE_RE).describe("YYYY-MM-DD (소유자 시간대)");
const time = z.string().regex(TIME_RE).describe("HH:mm. 없으면 날짜만");

const listInput = z.object({
  view: z
    .enum(["today", "upcoming", "all", "done"])
    .default("today")
    .describe("today: 지난 마감+오늘, upcoming: 앞으로, all: 열린 할 일 전체, done: 완료/취소"),
  query: z.string().max(200).optional().describe("제목/메모 검색어"),
  tag: tagSchema.optional(),
  limit: z.number().int().min(1).max(50).default(20),
});
const getInput = z.object({ id });
const fieldsInput = {
  title: z.string().trim().min(1).max(500),
  notes: z.string().max(20_000).optional(),
  due: date.nullable().optional(),
  dueTime: time.nullable().optional(),
  priority: z
    .number()
    .int()
    .min(0)
    .max(4)
    .optional()
    .describe("0 없음, 1 낮음, 2 보통, 3 높음, 4 긴급"),
  tags: z.array(tagSchema).max(10).optional(),
  project: z.string().trim().min(1).max(100).optional().describe("프로젝트 이름 (있는 것만)"),
  rrule: rruleSchema.nullable().optional().describe("반복 RRULE (예: FREQ=WEEKLY;BYDAY=MO)"),
};
const createInput = z.object({
  ...fieldsInput,
  parentId: z.uuid().optional().describe("하위 작업이면 상위 할 일 ID"),
});
const updateInput = z.object({
  id,
  ...fieldsInput,
  title: fieldsInput.title.optional(),
  status: z.enum(["todo", "doing", "cancelled"]).optional(),
});
const completeInput = z.object({ id });
const deleteInput = z.object({ id });

function dueText(t: { dueDate: string | null; dueTime: string | null }): string {
  if (t.dueDate === null) return "(없음)";
  return t.dueTime === null ? t.dueDate : `${t.dueDate} ${t.dueTime}`;
}

function brief(t: TaskItem, projects: Map<string, string>) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    due: t.dueDate === null ? null : dueText(t),
    priority: t.priority,
    tags: t.tags,
    project: t.projectId === null ? null : (projects.get(t.projectId) ?? null),
    subtasks: t.subtaskCount > 0 ? `${t.subtaskDone}/${t.subtaskCount}` : undefined,
    link: `/app/tasks?task=${t.id}`,
  };
}

export function tasksAgentTools(ctx: ModuleContext, svc: TaskService): AgentToolDef[] {
  const projectMap = async () => new Map((await svc.projects()).map((p) => [p.id, p.name]));
  const projectId = async (name: string | undefined) => {
    if (name === undefined) return undefined;
    const p = (await svc.projects()).find((x) => x.name === name && !x.archived);
    if (p === undefined) throw new Error(`프로젝트를 찾을 수 없습니다: ${name}`);
    return p.id;
  };
  const fieldsPreview = (i: z.infer<typeof createInput> | z.infer<typeof updateInput>) => {
    const f: Array<{ label: string; value: string }> = [];
    if (i.title !== undefined) f.push({ label: "제목", value: i.title });
    if (i.due !== undefined)
      f.push({ label: "마감", value: dueText({ dueDate: i.due, dueTime: i.dueTime ?? null }) });
    if (i.priority !== undefined)
      f.push({ label: "우선순위", value: PRIORITY_LABELS[i.priority] ?? "" });
    if (i.tags !== undefined)
      f.push({ label: "태그", value: i.tags.map((t) => `#${t}`).join(" ") });
    if (i.project !== undefined) f.push({ label: "프로젝트", value: i.project });
    if (i.rrule !== undefined && i.rrule !== null)
      f.push({ label: "반복", value: describeRrule(i.rrule) });
    return f;
  };

  const listTasks: AgentToolDef<typeof listInput> = {
    name: "list_tasks",
    description:
      "할 일 목록 (오늘/예정/전체/완료). 제목, 마감, 우선순위, 태그, 프로젝트를 돌려준다",
    risk: "read",
    input: listInput,
    execute: async (input) => {
      const res = await svc.list({
        view: input.view,
        q: input.query,
        tag: input.tag,
        limit: input.limit,
      });
      const projects = await projectMap();
      return { today: res.today, items: res.items.map((t) => brief(t, projects)) };
    },
  };

  const getTask: AgentToolDef<typeof getInput> = {
    name: "get_task",
    description: "할 일 하나의 메모, 하위 작업, 연결된 메일/메모/일정/파일을 읽는다",
    risk: "read",
    // 메모는 메일에서 뽑아 온 글일 수 있다
    untrusted: true,
    input: getInput,
    execute: async (input) => {
      const d = await svc.detail(input.id);
      const projects = await projectMap();
      return {
        ...brief(d, projects),
        notes: d.notes.slice(0, 20_000),
        repeat: d.rrule === null ? null : describeRrule(d.rrule),
        subtasks: d.subtasks.map((s) => brief(s, projects)),
        links: d.links.map((l) => ({ kind: l.kind, title: l.title, broken: l.broken, uri: l.uri })),
      };
    },
  };

  const createTask: AgentToolDef<typeof createInput> = {
    name: "create_task",
    description: "할 일을 만든다 (마감, 우선순위, 태그, 프로젝트, 반복, 하위 작업)",
    risk: "write",
    input: createInput,
    preview: async (input): Promise<ToolPreview> => ({
      title: input.parentId === undefined ? "할 일 만들기" : "하위 작업 만들기",
      fields: fieldsPreview(input),
      ...(input.notes === undefined || input.notes === "" ? {} : { diff: input.notes }),
    }),
    execute: async (input) => {
      const t = await svc.create({
        title: input.title,
        notes: input.notes ?? "",
        status: "todo",
        priority: input.priority ?? 0,
        dueDate: input.due ?? null,
        dueTime: input.due === undefined || input.due === null ? null : (input.dueTime ?? null),
        tz: null,
        startDate: null,
        projectId: (await projectId(input.project)) ?? null,
        tags: input.tags ?? [],
        parentId: input.parentId ?? null,
        rrule: input.rrule ?? null,
        repeatFrom: "due",
        reminder: null,
        links: [],
      });
      return {
        id: t.id,
        title: t.title,
        due: t.dueDate === null ? null : dueText(t),
        link: `/app/tasks?task=${t.id}`,
      };
    },
  };

  const updateTask: AgentToolDef<typeof updateInput> = {
    name: "update_task",
    description: "할 일을 고친다 (바꿀 필드만). 완료는 complete_task를 쓴다",
    risk: "write",
    input: updateInput,
    preview: async (input): Promise<ToolPreview> => {
      const cur = await svc.item(input.id);
      return {
        title: "할 일 고치기",
        summary: `대상: ${cur.title}`,
        fields: [
          ...fieldsPreview(input),
          ...(input.status === undefined
            ? []
            : [{ label: "상태", value: STATUS_LABELS[input.status] }]),
        ],
        links: [{ label: "할 일 열기", uri: `/app/tasks?task=${cur.id}` }],
      };
    },
    execute: async (input) => {
      const t = await svc.update(input.id, {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.due === undefined ? {} : { dueDate: input.due }),
        ...(input.dueTime === undefined ? {} : { dueTime: input.dueTime }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        ...(input.project === undefined
          ? {}
          : { projectId: (await projectId(input.project)) ?? null }),
        ...(input.rrule === undefined ? {} : { rrule: input.rrule }),
        ...(input.status === undefined ? {} : { status: input.status }),
      });
      return {
        id: t.id,
        title: t.title,
        status: t.status,
        due: t.dueDate === null ? null : dueText(t),
      };
    },
  };

  const completeTask: AgentToolDef<typeof completeInput> = {
    name: "complete_task",
    description: "할 일을 완료한다. 반복 할 일이면 다음 회차가 생긴다",
    risk: "write",
    input: completeInput,
    preview: async (input): Promise<ToolPreview> => {
      const cur = await svc.item(input.id);
      return {
        title: "할 일 완료",
        fields: [
          { label: "제목", value: cur.title },
          { label: "마감", value: dueText(cur) },
          ...(cur.rrule === null
            ? []
            : [{ label: "반복", value: `${describeRrule(cur.rrule)} (다음 회차를 만든다)` }]),
        ],
      };
    },
    execute: async (input) => {
      const r = await svc.complete(input.id);
      return {
        id: r.task.id,
        status: r.task.status,
        next: r.next === null ? null : { id: r.next.id, due: dueText(r.next) },
      };
    },
  };

  const deleteTask: AgentToolDef<typeof deleteInput> = {
    name: "delete_task",
    description: "할 일을 지운다 (하위 작업도 함께). 되돌릴 수 없다",
    risk: "destructive",
    input: deleteInput,
    preview: async (input): Promise<ToolPreview> => {
      const d = await svc.detail(input.id);
      return {
        title: "할 일 지우기",
        summary: "되돌릴 수 없습니다.",
        fields: [
          { label: "제목", value: d.title },
          { label: "하위 작업", value: `${d.subtasks.length}개 함께 지움` },
        ],
      };
    },
    execute: async (input) => {
      const ids = await svc.remove(input.id);
      await ctx.audit({ action: "agent.delete", target: input.id, meta: { count: ids.length } });
      return { deleted: ids.length };
    },
  };

  return [listTasks, getTask, createTask, updateTask, completeTask, deleteTask] as AgentToolDef[];
}
