import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// 할 일 모듈 테이블 (SPEC 7.16, ADR 043). 모듈은 `@desk/db/tasks`로만 가져다 쓴다.

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const taskProjects = pgTable("task_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  color: text("color").notNull().default("#e05a8a"),
  position: doublePrecision("position").notNull().default(0),
  archived: boolean("archived").notNull().default(false),
  createdAt: createdAt(),
});

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    /** 마크다운 메모 */
    notes: text("notes").notNull().default(""),
    /** todo | doing | done | cancelled */
    status: text("status").notNull().default("todo"),
    /** 0 없음, 1 낮음, 2 보통, 3 높음, 4 긴급 */
    priority: smallint("priority").notNull().default(0),
    /** `YYYY-MM-DD` */
    dueDate: text("due_date"),
    /** `HH:mm`. 없으면 날짜만 */
    dueTime: text("due_time"),
    /** IANA 시간대 (시각이 있는 마감) */
    tz: text("tz"),
    /** 시각이 있는 마감의 UTC */
    dueAt: timestamp("due_at", { withTimezone: true }),
    startDate: text("start_date"),
    projectId: uuid("project_id").references(() => taskProjects.id, { onDelete: "set null" }),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    parentId: uuid("parent_id").references((): AnyPgColumn => tasks.id, { onDelete: "cascade" }),
    position: doublePrecision("position").notNull().default(0),
    rrule: text("rrule"),
    /** due | completed */
    repeatFrom: text("repeat_from").notNull().default("due"),
    /** 마감 기준 반복의 첫 회차 (`YYYY-MM-DD` 또는 `YYYY-MM-DDTHH:mm`) */
    seriesStart: text("series_start"),
    /** 같은 반복의 회차를 묶는다 */
    seriesId: uuid("series_id"),
    /** 마감 몇 분 전에 알릴지. null이면 모듈 기본값, -1이면 알리지 않는다 */
    reminder: integer("reminder"),
    /** 다음 알림 시각 (계산 값) */
    remindAt: timestamp("remind_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("tasks_status_position_idx").on(t.status, t.position),
    index("tasks_due_idx").on(t.dueDate),
    index("tasks_parent_idx").on(t.parentId),
    index("tasks_project_idx").on(t.projectId),
    index("tasks_remind_idx")
      .on(t.remindAt)
      .where(sql`${t.remindedAt} is null and ${t.remindAt} is not null`),
  ],
);

export const taskLinks = pgTable(
  "task_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** mail | note | event | file */
    kind: text("kind").notNull(),
    /** 각 모듈의 외부 식별자 (메일 ID, 파일 볼륨 경로, `<calendarId>|<uid>`) */
    target: text("target").notNull(),
    /** 만들 때의 표시 이름 */
    title: text("title").notNull().default(""),
    broken: boolean("broken").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("task_links_task_target").on(t.taskId, t.kind, t.target),
    index("task_links_target_idx").on(t.kind, t.target),
  ],
);
