import { z } from "zod";

// 할 일 API 형식 (SPEC 7.16, ADR 043). 서버와 웹이 같이 쓴다.

export const TASK_STATUSES = ["todo", "doing", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const taskStatusSchema = z.enum(TASK_STATUSES);

export function toStatus(s: string): TaskStatus {
  return TASK_STATUSES.find((x) => x === s) ?? "todo";
}

export function isLinkKind(s: string): s is LinkKind {
  return LINK_KINDS.some((k) => k === s);
}

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "할 일",
  doing: "진행 중",
  done: "완료",
  cancelled: "취소",
};

export const PRIORITY_LABELS = ["없음", "낮음", "보통", "높음", "긴급"] as const;

export const LINK_KINDS = ["mail", "note", "event", "file"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const LINK_KIND_LABELS: Record<LinkKind, string> = {
  mail: "메일",
  note: "메모",
  event: "일정",
  file: "파일",
};

/** 하위 작업 깊이 제한 (부모 → 자식 → 손자) */
export const MAX_TASK_DEPTH = 3;

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const dateSchema = z
  .string()
  .regex(DATE_RE, "YYYY-MM-DD")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "날짜가 올바르지 않습니다");
const timeSchema = z.string().regex(TIME_RE, "HH:mm");
/** `#` 없이. 공백/쉼표 없는 1~40자 */
export const tagSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\s#,+!]+$/, "태그에는 공백, #, +, !, 쉼표를 쓸 수 없습니다");
/** `FREQ=…` (앞의 `RRULE:`은 떼고 받는다). 실제 해석은 서버가 ical.js로 검사한다 */
export const rruleSchema = z
  .string()
  .trim()
  .max(500)
  .transform((s) => s.replace(/^RRULE:/i, ""))
  .pipe(z.string().regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Za-z0-9,+-]+)*$/));

export const linkInputSchema = z.object({
  kind: z.enum(LINK_KINDS),
  target: z.string().min(1).max(4096),
});
export type LinkInput = z.infer<typeof linkInputSchema>;

const fields = {
  title: z.string().trim().min(1).max(500),
  notes: z.string().max(100_000),
  status: taskStatusSchema,
  priority: z.number().int().min(0).max(4),
  dueDate: dateSchema.nullable(),
  dueTime: timeSchema.nullable(),
  tz: z.string().min(1).max(64).nullable(),
  startDate: dateSchema.nullable(),
  projectId: z.uuid().nullable(),
  tags: z.array(tagSchema).max(20),
  parentId: z.uuid().nullable(),
  rrule: rruleSchema.nullable(),
  repeatFrom: z.enum(["due", "completed"]),
  /** 마감 몇 분 전에 알릴지. null이면 기본값, -1이면 알리지 않음 */
  reminder: z
    .number()
    .int()
    .min(-1)
    .max(14 * 24 * 60)
    .nullable(),
};

export const taskInputSchema = z.object({
  title: fields.title,
  notes: fields.notes.default(""),
  status: fields.status.default("todo"),
  priority: fields.priority.default(0),
  dueDate: fields.dueDate.default(null),
  dueTime: fields.dueTime.default(null),
  tz: fields.tz.default(null),
  startDate: fields.startDate.default(null),
  projectId: fields.projectId.default(null),
  tags: fields.tags.default([]),
  parentId: fields.parentId.default(null),
  rrule: fields.rrule.default(null),
  repeatFrom: fields.repeatFrom.default("due"),
  reminder: fields.reminder.default(null),
  links: z.array(linkInputSchema).max(10).default([]),
});
export type TaskInput = z.input<typeof taskInputSchema>;
export type TaskInputParsed = z.output<typeof taskInputSchema>;

export const taskPatchSchema = z
  .object({
    title: fields.title,
    notes: fields.notes,
    status: fields.status,
    priority: fields.priority,
    dueDate: fields.dueDate,
    dueTime: fields.dueTime,
    tz: fields.tz,
    startDate: fields.startDate,
    projectId: fields.projectId,
    tags: fields.tags,
    parentId: fields.parentId,
    rrule: fields.rrule,
    repeatFrom: fields.repeatFrom,
    reminder: fields.reminder,
  })
  .partial();
export type TaskPatch = z.input<typeof taskPatchSchema>;
export type TaskPatchParsed = z.output<typeof taskPatchSchema>;

export const taskLinkSchema = z.object({
  id: z.uuid(),
  kind: z.enum(LINK_KINDS),
  target: z.string(),
  title: z.string(),
  broken: z.boolean(),
  /** 앱 딥링크 (끊긴 링크면 null) */
  uri: z.string().nullable(),
});
export type TaskLink = z.infer<typeof taskLinkSchema>;

export const taskItemSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  notes: z.string(),
  status: taskStatusSchema,
  priority: z.number(),
  dueDate: z.string().nullable(),
  dueTime: z.string().nullable(),
  tz: z.string().nullable(),
  dueAt: z.string().nullable(),
  startDate: z.string().nullable(),
  projectId: z.uuid().nullable(),
  tags: z.array(z.string()),
  parentId: z.uuid().nullable(),
  position: z.number(),
  rrule: z.string().nullable(),
  repeatFrom: z.enum(["due", "completed"]),
  seriesId: z.uuid().nullable(),
  reminder: z.number().nullable(),
  remindAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  subtaskCount: z.number(),
  subtaskDone: z.number(),
  linkCount: z.number(),
});
export type TaskItem = z.infer<typeof taskItemSchema>;

export const taskDetailSchema = taskItemSchema.extend({
  subtasks: z.array(taskItemSchema),
  links: z.array(taskLinkSchema),
  /** 부모 → 이 할 일까지의 제목 (브레드크럼) */
  ancestors: z.array(z.object({ id: z.uuid(), title: z.string() })),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color: z.string(),
  position: z.number(),
  archived: z.boolean(),
  openCount: z.number(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#e05a8a"),
});

export const TASK_VIEWS = ["today", "upcoming", "all", "board", "done"] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

export const listQuerySchema = z.object({
  view: z.enum(TASK_VIEWS).default("all"),
  /** 프로젝트 ID 또는 `none`(프로젝트 없음) */
  project: z.union([z.uuid(), z.literal("none")]).optional(),
  tag: tagSchema.optional(),
  /** 이 우선순위 이상 */
  priority: z.coerce.number().int().min(0).max(4).optional(),
  status: z
    .string()
    .max(60)
    .transform((s) => s.split(",").filter((x) => x !== ""))
    .pipe(z.array(taskStatusSchema).max(4))
    .optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type ListQuery = z.input<typeof listQuerySchema>;

export const taskListSchema = z.object({
  items: z.array(taskItemSchema),
  /** 소유자 시간대 기준 오늘 (`YYYY-MM-DD`) */
  today: z.string(),
});
export type TaskList = z.infer<typeof taskListSchema>;

export const moveInputSchema = z.object({
  status: taskStatusSchema.optional(),
  /** 바로 위(앞)에 올 할 일 */
  afterId: z.uuid().nullable().optional(),
  /** 바로 아래(뒤)에 올 할 일 */
  beforeId: z.uuid().nullable().optional(),
});
