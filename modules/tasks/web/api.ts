import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import { z } from "zod";
import {
  projectSchema,
  taskDetailSchema,
  taskItemSchema,
  taskLinkSchema,
  taskListSchema,
  type LinkInput,
  type LinkKind,
  type TaskInput,
  type TaskItem,
  type TaskPatch,
  type TaskStatus,
  type TaskView,
} from "../shared/types.ts";

const BASE = "/api/modules/tasks";

function qs(q: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

export interface ListParams {
  view: TaskView;
  project?: string;
  tag?: string;
  priority?: number;
  /** 쉼표로 구분한 상태 */
  status?: string;
  q?: string;
  limit?: number;
}

export const tasksApi = {
  list: (q: ListParams) =>
    apiRequest(
      `${BASE}/tasks${qs({
        view: q.view,
        project: q.project,
        tag: q.tag,
        priority: q.priority,
        status: q.status,
        q: q.q,
        limit: q.limit,
      })}`,
      { schema: taskListSchema },
    ),
  detail: (id: string) => apiRequest(`${BASE}/tasks/${id}`, { schema: taskDetailSchema }),
  create: (t: TaskInput) =>
    apiRequest(`${BASE}/tasks`, { method: "POST", body: t, schema: taskItemSchema }),
  update: (id: string, patch: TaskPatch) =>
    apiRequest(`${BASE}/tasks/${id}`, { method: "PATCH", body: patch, schema: taskItemSchema }),
  remove: (id: string) =>
    apiRequest(`${BASE}/tasks/${id}?confirm=1`, {
      method: "DELETE",
      schema: z.object({ deleted: z.number() }),
    }),
  complete: (id: string) =>
    apiRequest(`${BASE}/tasks/${id}/complete`, {
      method: "POST",
      schema: z.object({ task: taskItemSchema, next: taskItemSchema.nullable() }),
    }),
  reopen: (id: string) =>
    apiRequest(`${BASE}/tasks/${id}/reopen`, { method: "POST", schema: taskItemSchema }),
  move: (
    id: string,
    body: { status?: TaskStatus; afterId?: string | null; beforeId?: string | null },
  ) => apiRequest(`${BASE}/tasks/${id}/move`, { method: "POST", body, schema: taskItemSchema }),
  addLink: (id: string, link: LinkInput) =>
    apiRequest(`${BASE}/tasks/${id}/links`, { method: "POST", body: link, schema: taskLinkSchema }),
  removeLink: (id: string, linkId: string) =>
    apiRequest(`${BASE}/tasks/${id}/links/${linkId}`, { method: "DELETE" }),
  linked: (kind: LinkKind, target: string) =>
    apiRequest(`${BASE}/linked${qs({ kind, target })}`, {
      schema: z.object({ items: z.array(taskItemSchema) }),
    }),
  due: (from: string, to: string) =>
    apiRequest(`${BASE}/due${qs({ from, to })}`, {
      schema: z.object({ items: z.array(taskItemSchema) }),
    }),
  projects: () =>
    apiRequest(`${BASE}/projects`, { schema: z.object({ items: z.array(projectSchema) }) }),
  createProject: (name: string, color?: string) =>
    apiRequest(`${BASE}/projects`, {
      method: "POST",
      body: { name, ...(color === undefined ? {} : { color }) },
      schema: projectSchema,
    }),
  updateProject: (id: string, patch: { name?: string; color?: string; archived?: boolean }) =>
    apiRequest(`${BASE}/projects/${id}`, { method: "PATCH", body: patch }),
  removeProject: (id: string) => apiRequest(`${BASE}/projects/${id}`, { method: "DELETE" }),
  tags: () => apiRequest(`${BASE}/tags`, { schema: z.object({ items: z.array(z.string()) }) }),
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const WEEK = "일월화수목금토";

/** 마감 표시: 오늘/내일/어제/요일/날짜 + 시각 */
export function dueLabel(t: Pick<TaskItem, "dueDate" | "dueTime">, today: string): string {
  if (t.dueDate === null) return "";
  const d = new Date(`${t.dueDate}T00:00:00`);
  const base = new Date(`${today}T00:00:00`);
  const diff = Math.round((d.getTime() - base.getTime()) / 86_400_000);
  const day =
    diff === 0
      ? "오늘"
      : diff === 1
        ? "내일"
        : diff === -1
          ? "어제"
          : diff > 1 && diff < 7
            ? `${WEEK.charAt(d.getDay())}요일`
            : d.getFullYear() === base.getFullYear()
              ? `${d.getMonth() + 1}월 ${d.getDate()}일`
              : `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
  return t.dueTime === null ? day : `${day} ${t.dueTime}`;
}

export function isOverdue(
  t: Pick<TaskItem, "dueDate" | "dueAt" | "status">,
  today: string,
): boolean {
  if (t.status === "done" || t.status === "cancelled" || t.dueDate === null) return false;
  if (t.dueAt !== null) return Date.parse(t.dueAt) < Date.now();
  return t.dueDate < today;
}

export const PRIORITY_COLORS = [
  "",
  "text-sky-500",
  "text-amber-500",
  "text-orange-500",
  "text-red-500",
];

export const PROJECT_COLORS = [
  "#e05a8a",
  "#c06ad8",
  "#7c5cd6",
  "#2f8fd8",
  "#1fa37a",
  "#e0a030",
  "#d9534f",
  "#5b6b7f",
];
