import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// agent (SPEC 7.10, T6.15, ADR 035). 한 run은 대화 하나다. 사용자가 이어서 말하면 같은 run에 메시지를 더하고
// 다시 실행한다. 대화 내용(`messages`)은 AI SDK ModelMessage 배열 그대로 둔다.

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    /** `queued` | `running` | `waiting_approval` | `completed` | `failed` | `stopped` */
    status: text("status").notNull().default("queued"),
    /** AI SDK ModelMessage[] */
    messages: jsonb("messages").$type<unknown[]>().notNull().default([]),
    /** 화면용 기록 (도구 호출, 승인, 오류 등) */
    events: jsonb("events").$type<unknown[]>().notNull().default([]),
    /** 외부 콘텐츠를 읽었는가 (이후 external 도구는 항상 승인) */
    tainted: boolean("tainted").notNull().default(false),
    /** run 시작 시 고정한 스킬 목록 (이름 + 설명) */
    skills: jsonb("skills").$type<unknown[]>().notNull().default([]),
    steps: integer("steps").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    error: text("error"),
    /** 이번 turn이 시작된 시각 (실행 시간 제한) */
    turnStartedAt: timestamp("turn_started_at", { withTimezone: true }),
    /** 자동화가 시작한 run (ADR 050): `{ kind: "automation", ruleId, runId }` */
    origin: jsonb("origin").$type<Record<string, unknown>>(),
    /** 쓸 수 있는 도구 이름 (없으면 전체) */
    toolScope: jsonb("tool_scope").$type<string[]>(),
    /** 승인 없이 실행할 write 도구 (자동화 허용 목록) */
    autoAllow: jsonb("auto_allow").$type<string[]>().notNull().default([]),
    /** 이 시각까지 모든 승인 요청을 자동 승인한다 (사용자가 켠 10분 자동 승인, ADR 063) */
    autoApproveUntil: timestamp("auto_approve_until", { withTimezone: true }),
    /** 대화 압축 상태 (ADR 065): `{ upTo, summary, tainted, eventIndex, at }`. 없으면 압축 안 함 */
    compaction: jsonb("compaction").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_runs_updated_idx").on(t.updatedAt)],
);

export interface ToolPreviewValue {
  title: string;
  summary?: string;
  diff?: string;
  fields?: Array<{ label: string; value: string }>;
  links?: Array<{ label: string; uri: string }>;
}

export const agentApprovals = pgTable(
  "agent_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    /** AI SDK가 붙인 승인 요청 ID (`tool-approval-response`에 돌려준다) */
    sdkApprovalId: text("sdk_approval_id").notNull(),
    toolName: text("tool_name").notNull(),
    /** 실제 적용한 위험도 (`write` | `destructive` | `external`) */
    risk: text("risk").notNull(),
    input: jsonb("input").$type<unknown>().notNull(),
    preview: jsonb("preview").$type<ToolPreviewValue>().notNull(),
    /** 승인 카드 내용의 해시. 실행 직전에 다시 계산해 다르면 거부한다 */
    previewHash: text("preview_hash").notNull(),
    requiresReauth: boolean("requires_reauth").notNull().default(false),
    /** `pending` | `approved` | `rejected` | `expired` | `executed` | `failed` */
    status: text("status").notNull().default("pending"),
    /** `app` | `notification` | `auto_window` */
    decidedVia: text("decided_via"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    notificationId: uuid("notification_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // run_id 단독 조회는 아래 유니크 인덱스의 선두 컬럼으로 충분하다
    uniqueIndex("agent_approvals_call_uq").on(t.runId, t.toolCallId),
    index("agent_approvals_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.status} = 'pending'`),
    index("agent_approvals_notification_idx").on(t.notificationId),
  ],
);

/**
 * 답변 피드백 (T15.18). 화면 기록(`agent_runs.events`)의 assistant 이벤트 하나에 👍/👎 하나.
 * 👎 + 코멘트는 사용자 피드백으로 장기 메모리에 저장하고, 평가 시나리오 후보로 내보낸다.
 */
export const agentFeedback = pgTable(
  "agent_feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    /** `agent_runs.events` 안의 순번 (assistant 이벤트) */
    eventIndex: integer("event_index").notNull(),
    /** 1 좋음, -1 나쁨 */
    rating: integer("rating").notNull(),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_feedback_event_uq").on(t.runId, t.eventIndex),
    index("agent_feedback_rating_idx").on(t.rating, t.createdAt),
  ],
);

export interface McpToolSnapshot {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations?: Record<string, unknown>;
}

export interface McpToolPolicy {
  enabled: boolean;
  /** 사용자가 낮춘 위험도. 없으면 external */
  risk?: "read" | "write" | "destructive" | "external";
}

/** MCP 서버 (ADR 031). 헤더/환경변수 값은 `secrets`의 `agent.mcp:<id>:<name>`에 둔다 */
export const mcpServers = pgTable(
  "mcp_servers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** `http` | `sse` | `stdio` */
    transport: text("transport").notNull(),
    url: text("url"),
    command: text("command"),
    args: jsonb("args").$type<string[]>().notNull().default([]),
    /** 헤더(원격) 또는 환경변수(stdio) 이름. 값은 secrets */
    secretNames: jsonb("secret_names").$type<string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    toolPolicy: jsonb("tool_policy").$type<Record<string, McpToolPolicy>>().notNull().default({}),
    /** 사용자가 승인한 도구 목록과 해시 (도구 고정) */
    toolsSnapshot: jsonb("tools_snapshot").$type<McpToolSnapshot[]>(),
    toolsHash: text("tools_hash"),
    /** 마지막 연결에서 받은, 아직 승인하지 않은 도구 목록 (해시가 다를 때) */
    pendingSnapshot: jsonb("pending_snapshot").$type<McpToolSnapshot[]>(),
    /** `unknown` | `ok` | `changed` | `error` */
    status: text("status").notNull().default("unknown"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("mcp_servers_slug_uq").on(t.slug)],
);
