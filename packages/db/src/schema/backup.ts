import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// 전체 백업 (SPEC 7.22, ADR 054). 자격증명은 이 테이블에 두지 않고 `secrets`(`backup.target.<id>`)에 암호화해 둔다.

export const backupTargets = pgTable(
  "backup_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** `local` | `sftp` | `s3` | `rest` */
    kind: text("kind").notNull(),
    /** 자격증명을 뺀 설정 (엔드포인트, 버킷, 경로, 호스트 등) */
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    initializedAt: timestamp("initialized_at", { withTimezone: true }),
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    lastTestState: text("last_test_state"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("backup_targets_kind_check", sql`${t.kind} in ('local', 'sftp', 's3', 'rest')`)],
);

export const backupRuns = pgTable(
  "backup_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id").references(() => backupTargets.id, { onDelete: "set null" }),
    /** `backup` | `forget` | `check` | `restore` | `export` | `full_restore` */
    kind: text("kind").notNull(),
    /** `schedule` | `manual` | `pre_restore` | `pre_upgrade` | `cli` */
    trigger: text("trigger").notNull(),
    /** `running` | `ok` | `failed` */
    status: text("status").notNull().default("running"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    snapshotId: text("snapshot_id"),
    bytesAdded: bigint("bytes_added", { mode: "number" }),
    totalBytes: bigint("total_bytes", { mode: "number" }),
    files: integer("files"),
    message: text("message"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
  },
  (t) => [
    index("backup_runs_started_idx").on(t.startedAt.desc()),
    index("backup_runs_kind_idx").on(t.kind, t.startedAt.desc()),
  ],
);
