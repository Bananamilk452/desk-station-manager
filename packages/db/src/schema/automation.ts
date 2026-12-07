import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// 자동화 (SPEC 7.20, ADR 050). gateway 코어 테이블이다.

export const automationRules = pgTable("automation_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  /** 트리거 ID (`automation.schedule`, `mail.new` 등) */
  triggerType: text("trigger_type").notNull(),
  triggerConfig: jsonb("trigger_config").$type<Record<string, unknown>>().notNull().default({}),
  conditions: jsonb("conditions").$type<unknown[]>().notNull().default([]),
  steps: jsonb("steps").$type<unknown[]>().notNull().default([]),
  /** 승인 없이 자동 실행할 write 도구 이름. 실행 때 다시 위험도를 확인한다 */
  allowlist: jsonb("allowlist").$type<string[]>().notNull().default([]),
  limits: jsonb("limits").$type<Record<string, unknown>>().notNull().default({}),
  notifyOnFailure: boolean("notify_on_failure").notNull().default(true),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  /** 자동으로 끈 이유 (연속 실패) */
  disabledReason: text("disabled_reason"),
  /** 웹훅 시크릿(`secret` 방식)의 SHA-256 hex. HMAC 방식 시크릿은 `secrets`에 암호화한다 */
  webhookSecretHash: text("webhook_secret_hash"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ruleId: uuid("rule_id").references(() => automationRules.id, { onDelete: "set null" }),
    ruleName: text("rule_name").notNull(),
    /** 실행 시작 때의 규칙 정의 (중간에 규칙을 고쳐도 이 실행은 그대로) */
    rule: jsonb("rule").$type<Record<string, unknown>>().notNull(),
    /** `queued` | `running` | `waiting_approval` | `waiting_agent` | `completed` | `failed` | ... */
    status: text("status").notNull().default("queued"),
    triggerType: text("trigger_type").notNull(),
    /** 트리거 이벤트 (`{ data, resource?, summary? }`) */
    event: jsonb("event").$type<Record<string, unknown>>().notNull(),
    triggerSummary: text("trigger_summary"),
    /** 외부 콘텐츠를 읽었는가 (이후 external 동작은 항상 승인 + 본인 확인) */
    tainted: boolean("tainted").notNull().default(false),
    /** 자동화 연쇄 깊이 (자동화가 만든 변경이 일으킨 실행은 +1) */
    depth: integer("depth").notNull().default(0),
    /** 다음에 실행할 단계 위치 */
    cursor: integer("cursor").notNull().default(0),
    /** 단계별 결과 (StepResult[]) */
    steps: jsonb("steps").$type<unknown[]>().notNull().default([]),
    /** 템플릿용 단계 출력 (`steps.<id>`) */
    outputs: jsonb("outputs").$type<Record<string, unknown>>().notNull().default({}),
    /** 승인 대기 정보 (단계, 위험도, 미리보기 해시, 기한, 알림 ID) */
    approval: jsonb("approval").$type<Record<string, unknown>>(),
    approvalExpiresAt: timestamp("approval_expires_at", { withTimezone: true }),
    /** 기다리는 에이전트 run */
    agentRunId: uuid("agent_run_id"),
    cost: numeric("cost", { mode: "number" }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("automation_runs_rule_idx").on(t.ruleId, t.createdAt.desc()),
    index("automation_runs_created_idx").on(t.createdAt.desc()),
    index("automation_runs_waiting_idx")
      .on(t.approvalExpiresAt)
      .where(sql`${t.status} = 'waiting_approval'`),
    index("automation_runs_agent_idx").on(t.agentRunId),
  ],
);
