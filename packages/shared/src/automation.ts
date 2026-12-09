import { z } from "zod";

// 자동화 (SPEC 7.20, ADR 050) 규칙/실행 형식. 웹과 gateway가 함께 쓴다.

export const STEP_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const QUALIFIED_RE = /^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9_.-]{0,63}$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** gateway 코어가 직접 제공하는 트리거/동작 */
export const CORE_TRIGGERS = {
  schedule: "automation.schedule",
  webhook: "automation.webhook",
  manual: "automation.manual",
} as const;
export const CORE_ACTIONS = {
  notify: "automation.notify",
  ai: "automation.ai",
  agent: "automation.agent",
  webhook: "automation.send_webhook",
} as const;

// ── 웹훅 보내기 대상 (ADR 056) ──
// URL/토큰은 서버에서 암호화해 두고 응답에는 가린 주소만 준다. 규칙은 대상 ID만 가리킨다.

export const DESTINATION_KINDS = ["discord", "slack", "telegram", "json"] as const;
export type DestinationKind = (typeof DESTINATION_KINDS)[number];
export const DESTINATION_KIND_LABEL: Record<DestinationKind, string> = {
  discord: "Discord",
  slack: "Slack",
  telegram: "Telegram",
  json: "일반 JSON",
};

const destName = z.string().trim().min(1).max(60);
const destUrl = z.string().trim().min(1).max(2048);
export const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;
const destHeaders = z
  .record(z.string().regex(HEADER_NAME_RE, "헤더 이름은 영문/숫자/-만"), z.string().max(2000))
  .refine((h) => Object.keys(h).length <= 10, "헤더는 10개까지");
export const TELEGRAM_TOKEN_RE = /^\d{1,20}:[A-Za-z0-9_-]{20,100}$/;
export const TELEGRAM_CHAT_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

/** 대상 만들기. 고칠 때는 비밀 칸(url, botToken, headers)을 비우면 이전 값을 그대로 쓴다 */
export const destinationInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("discord"),
    name: destName,
    url: destUrl.optional(),
    allowPrivate: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal("slack"),
    name: destName,
    url: destUrl.optional(),
    allowPrivate: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal("telegram"),
    name: destName,
    botToken: z.string().trim().regex(TELEGRAM_TOKEN_RE, "봇 토큰 형식이 아닙니다").optional(),
    chatId: z.string().trim().regex(TELEGRAM_CHAT_RE, "숫자 chat ID 또는 @채널"),
  }),
  z.object({
    kind: z.literal("json"),
    name: destName,
    url: destUrl.optional(),
    headers: destHeaders.optional(),
    allowPrivate: z.boolean().default(false),
  }),
]);
export type DestinationInput = z.input<typeof destinationInputSchema>;

export const destinationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(DESTINATION_KINDS),
  allowPrivate: z.boolean(),
  /** 가린 주소 (예: `discord.com/api/webhooks/…`) */
  target: z.string(),
  /** 일반 JSON: 헤더 이름만 (값은 주지 않는다) */
  headerNames: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AutomationDestination = z.infer<typeof destinationSchema>;

export const scheduleConfigSchema = z.object({
  /** `simple`: 매일/평일/매주 + 시각, `cron`: cron 식 */
  mode: z.enum(["simple", "cron"]).default("simple"),
  frequency: z.enum(["daily", "weekdays", "weekly"]).default("daily"),
  time: z.string().regex(HHMM_RE, "HH:mm 형식").default("08:00"),
  /** 매주일 때 요일 (0=일 … 6=토) */
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([1]),
  cron: z.string().max(120).default(""),
  /** IANA 시간대. 비우면 소유자 시간대 */
  timezone: z.string().max(64).default(""),
});
export type ScheduleConfig = z.infer<typeof scheduleConfigSchema>;

export const webhookConfigSchema = z.object({
  /** `secret`: 헤더의 시크릿, `hmac`: 본문 HMAC-SHA256 서명 */
  auth: z.enum(["secret", "hmac"]).default("secret"),
});
export type WebhookConfig = z.infer<typeof webhookConfigSchema>;

export const CONDITION_OPS = [
  "contains",
  "not_contains",
  "equals",
  "not_equals",
  "starts_with",
  "matches",
  "exists",
  "not_exists",
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];
export const CONDITION_OP_LABEL: Record<ConditionOp, string> = {
  contains: "포함",
  not_contains: "포함하지 않음",
  equals: "같음",
  not_equals: "같지 않음",
  starts_with: "시작",
  matches: "정규식",
  exists: "값 있음",
  not_exists: "값 없음",
};

export const conditionSchema = z.object({
  /** `trigger.<path>` */
  path: z
    .string()
    .max(200)
    .regex(/^trigger(\.[A-Za-z0-9_]+)+$/, "trigger.로 시작하는 변수 경로"),
  op: z.enum(CONDITION_OPS),
  value: z.string().max(500).default(""),
});
export type Condition = z.infer<typeof conditionSchema>;

export const stepSchema = z.object({
  id: z.string().regex(STEP_ID_RE, "소문자로 시작하는 영문/숫자/_ 32자 이하"),
  action: z.string().regex(QUALIFIED_RE),
  name: z.string().trim().max(100).optional(),
  /** 이 변수 값이 있을 때만 실행한다 (예: `steps.extract.events.0`). 없으면 건너뛴다 */
  when: z
    .string()
    .max(200)
    .regex(/^(trigger|steps)(\.[A-Za-z0-9_]+)+$/, "trigger. 또는 steps.로 시작하는 변수 경로")
    .optional(),
  /** `when` 값을 비교한다 (예: `steps.classify.label` 같음 `중요`). 없으면 "값 있음" */
  whenOp: z.enum(CONDITION_OPS).optional(),
  whenValue: z.string().max(500).optional(),
  /** 동작 입력. 문자열 안의 `{{trigger.x}}`, `{{steps.<id>.x}}`는 실행 때 채운다 */
  input: z.record(z.string(), z.unknown()).default({}),
});
export type AutomationStep = z.infer<typeof stepSchema>;

export const limitsSchema = z.object({
  maxRunsPerHour: z.number().int().min(1).max(120).default(12),
  maxDurationSec: z.number().int().min(10).max(3600).default(300),
  /** 실행 1회 LLM 비용 상한 (없으면 없음) */
  maxCostPerRun: z.number().min(0).max(1000).nullable().default(null),
  /** 이 규칙의 월 LLM 예산 (없으면 없음) */
  monthlyBudget: z.number().min(0).max(100_000).nullable().default(null),
});
export type AutomationLimits = z.infer<typeof limitsSchema>;

export const ruleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(1000).default(""),
    enabled: z.boolean().default(true),
    trigger: z.object({
      type: z.string().regex(QUALIFIED_RE),
      config: z.record(z.string(), z.unknown()).default({}),
    }),
    conditions: z.array(conditionSchema).max(20).default([]),
    steps: z.array(stepSchema).min(1).max(20),
    /** 승인 없이 자동 실행할 write 도구 이름 (destructive/external은 넣을 수 없다) */
    allowlist: z.array(z.string().regex(TOOL_NAME_RE)).max(50).default([]),
    limits: limitsSchema.prefault({}),
    notifyOnFailure: z.boolean().default(true),
  })
  .superRefine((r, ctx) => {
    const seen = new Set<string>();
    r.steps.forEach((s, i) => {
      if (seen.has(s.id))
        ctx.addIssue({ code: "custom", path: ["steps", i, "id"], message: "단계 ID가 겹칩니다" });
      seen.add(s.id);
      if (s.when === undefined && (s.whenOp !== undefined || s.whenValue !== undefined))
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "when"],
          message: "비교할 변수 경로(when)가 필요합니다",
        });
    });
  });
export type RuleInput = z.input<typeof ruleInputSchema>;
export type RuleDef = z.infer<typeof ruleInputSchema>;

/** 무인 실행 정책 결과 (SPEC 7.20) */
export const STEP_MODES = ["auto", "suggest", "approve"] as const;
export type StepMode = (typeof STEP_MODES)[number];
export const STEP_MODE_LABEL: Record<StepMode, string> = {
  auto: "자동 실행",
  suggest: "제안 (승인 후 실행)",
  approve: "승인 + 본인 확인",
};

export const RISKS = ["read", "write", "destructive", "external"] as const;

export const RUN_STATUSES = [
  "queued",
  "running",
  "waiting_approval",
  "waiting_agent",
  "completed",
  "failed",
  "rejected",
  "expired",
  "skipped",
  "stopped",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: "대기",
  running: "실행 중",
  waiting_approval: "승인 대기",
  waiting_agent: "에이전트 실행 중",
  completed: "완료",
  failed: "실패",
  rejected: "거부됨",
  expired: "승인 만료",
  skipped: "건너뜀",
  stopped: "중지",
};

export const STEP_STATUSES = [
  "pending",
  "running",
  "done",
  "failed",
  "skipped",
  "waiting",
  "rejected",
  "expired",
  "preview",
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

const previewSchema = z.object({
  title: z.string(),
  summary: z.string().optional(),
  diff: z.string().optional(),
  fields: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  links: z.array(z.object({ label: z.string(), uri: z.string() })).optional(),
});
export type StepPreview = z.infer<typeof previewSchema>;

export const stepResultSchema = z.object({
  id: z.string(),
  action: z.string(),
  name: z.string(),
  status: z.enum(STEP_STATUSES),
  mode: z.enum(STEP_MODES).nullable(),
  risk: z.enum(RISKS).nullable(),
  tool: z.string().nullable(),
  /** 결과 요약 (외부 콘텐츠면 잘린 글) */
  summary: z.string().nullable(),
  error: z.string().nullable(),
  preview: previewSchema.nullable(),
  agentRunId: z.string().nullable(),
  cost: z.number().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type StepResult = z.infer<typeof stepResultSchema>;

export const ruleSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  trigger: z.object({ type: z.string(), config: z.record(z.string(), z.unknown()) }),
  conditions: z.array(conditionSchema),
  steps: z.array(stepSchema),
  allowlist: z.array(z.string()),
  limits: limitsSchema,
  notifyOnFailure: z.boolean(),
  consecutiveFailures: z.number(),
  disabledReason: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  lastStatus: z.enum(RUN_STATUSES).nullable(),
  monthCost: z.number(),
  /** 웹훅 트리거: URL과 시크릿 발급 여부 (시크릿 값은 발급할 때 한 번만) */
  webhook: z
    .object({ url: z.string(), auth: z.enum(["secret", "hmac"]), hasSecret: z.boolean() })
    .nullable(),
  /** 스케줄 트리거: 다음 실행 시각 */
  nextRuns: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AutomationRule = z.infer<typeof ruleSchema>;

export const runSummarySchema = z.object({
  id: z.uuid(),
  ruleId: z.uuid().nullable(),
  ruleName: z.string(),
  status: z.enum(RUN_STATUSES),
  triggerType: z.string(),
  triggerSummary: z.string().nullable(),
  tainted: z.boolean(),
  cost: z.number().nullable(),
  error: z.string().nullable(),
  /** 승인 대기 중이면 기한 */
  approvalExpiresAt: z.string().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const runDetailSchema = runSummarySchema.extend({
  steps: z.array(stepResultSchema),
  pendingStep: z.string().nullable(),
  requiresReauth: z.boolean(),
  depth: z.number(),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

export const catalogSchema = z.object({
  triggers: z.array(
    z.object({
      id: z.string(),
      moduleId: z.string(),
      name: z.string(),
      description: z.string().nullable(),
      untrusted: z.boolean(),
      configSchema: z.record(z.string(), z.unknown()),
      variables: z.array(z.object({ path: z.string(), label: z.string() })),
      samples: z.boolean(),
    }),
  ),
  actions: z.array(
    z.object({
      id: z.string(),
      moduleId: z.string(),
      name: z.string(),
      description: z.string().nullable(),
      /** 대응하는 에이전트 도구 (코어 동작은 null) */
      tool: z.string().nullable(),
      risk: z.enum(RISKS).nullable(),
      inputSchema: z.record(z.string(), z.unknown()),
    }),
  ),
  /** 에이전트 단계의 도구 범위/허용 목록 후보 */
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      risk: z.enum(RISKS),
      source: z.string(),
    }),
  ),
  paused: z.boolean(),
});
export type AutomationCatalog = z.infer<typeof catalogSchema>;

export const dryRunResultSchema = z.object({
  ok: z.boolean(),
  /** 트리거 입력으로 쓴 이벤트 */
  event: z.object({
    source: z.enum(["recent", "sample", "custom"]),
    data: z.record(z.string(), z.unknown()),
    summary: z.string().nullable(),
  }),
  conditionsMatched: z.boolean(),
  tainted: z.boolean(),
  steps: z.array(stepResultSchema),
  /** LLM 실제 호출 비용 (단가가 없으면 null) */
  cost: z.number().nullable(),
  error: z.string().nullable(),
});
export type DryRunResult = z.infer<typeof dryRunResultSchema>;
