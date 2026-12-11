import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  schema,
  sql,
  sum,
  type Database,
} from "@desk/db";
import { generateText } from "@desk/llm";
import { AI_ACTIONS } from "@desk/module-ai-actions/shared/actions";
import {
  automationSettingsSchema,
  type AutomationSettings,
} from "@desk/module-automation/manifest";
import type { AgentToolRisk, ResourceRef, ToolPreview } from "@desk/module-sdk";
import type {
  AutomationEvent,
  AutomationTriggerDef,
  ModuleResources,
} from "@desk/module-sdk/server";
import {
  AppError,
  CORE_ACTIONS,
  CORE_TRIGGERS,
  ErrorCode,
  RUN_STATUSES,
  ruleInputSchema,
  scheduleConfigSchema,
  stepResultSchema,
  webhookConfigSchema,
  type AutomationCatalog,
  type AutomationRule,
  type AutomationStep,
  type DryRunResult,
  type RuleDef,
  type RunDetail,
  type RunStatus,
  type RunSummary,
  type StepMode,
  type StepResult,
} from "@desk/shared";
import { z } from "zod";
import type { RequestInfo } from "../context.ts";
import type { AuditService } from "../core/audit.ts";
import type { SecretStore } from "../core/secrets.ts";
import type { AgentRunOutcome, AgentService } from "../agent/service.ts";
import { maxRisk, previewHash } from "../agent/policy.ts";
import type { AgentToolEntry } from "../agent/tools.ts";
import { toText, truncate, wrapUntrusted } from "../agent/untrusted.ts";
import { generateStructured } from "../ai/actions.ts";
import type { AiPolicyService } from "../ai/policy.ts";
import { planAction } from "../ai/prompts.ts";
import type { JobRunner } from "../jobs/queue.ts";
import type { LlmService } from "../llm/service.ts";
import type { Logger } from "../logger.ts";
import type { NotificationBus } from "../notifications/bus.ts";
import type { NotificationService } from "../notifications/service.ts";
import { automationContext, RecentWrites, type AutomationOrigin } from "./context.ts";
import {
  agentInputSchema,
  aiInputSchema,
  CORE_ACTION_DEFS,
  CORE_TRIGGER_DEFS,
  notifyInputSchema,
  webhookSendInputSchema,
} from "./core-defs.ts";
import type { DestinationService } from "./destinations.ts";
import { allowlistChanged, allowlistErrors, decideMode } from "./policy.ts";
import { describeSchedule, isValidTimeZone, nextRuns, ScheduleError, toCron } from "./schedule.ts";
import {
  checkRef,
  conditionsMatch,
  malformed,
  nowScope,
  refs,
  renderInput,
  stepWhen,
  TemplateError,
  type RenderOptions,
  type TemplateScope,
} from "./templates.ts";
import {
  generateWebhookSecret,
  hashSecret,
  presentedSecret,
  secretMatches,
  verifySignature,
} from "./webhook.ts";

// 자동화 실행기 (SPEC 7.20, T12.3~T12.14, ADR 050) 🔒
// 규칙 = 트리거 1개 + 조건 + 동작 목록 + 허용 목록 + 제한. 트리거가 오면 실행(run)을 만들고 작업 큐에서 단계를 차례로 돈다.
// 무인 실행 정책은 policy.ts의 decideMode 한 곳에서 정하고, 실행 직전마다 다시 판단한다.

export const AUTOMATION_MODULE_ID = "automation";
export const AUTOMATION_RUN_JOB = "automation.run";
export const AUTOMATION_TICK_JOB = "automation.tick";
export const AUTOMATION_EXPIRE_JOB = "automation.expire";
const WEBHOOK_SECRET_KEY = (id: string) => `automation.webhook:${id}`;
const ACTIVE: RunStatus[] = ["queued", "running", "waiting_approval", "waiting_agent"];
/** 실제로 단계를 진행 중인 상태 (대기열의 queued 제외) */
const BUSY: RunStatus[] = ["running", "waiting_approval", "waiting_agent"];
/** 규칙마다 앞 실행을 기다리는 실행 수 상한 */
const MAX_BACKLOG = 20;
const MAX_OUTPUT_CHARS = 100_000;

type RuleRow = typeof schema.automationRules.$inferSelect;
type RunRow = typeof schema.automationRuns.$inferSelect;

export interface TriggerEntry extends AutomationTriggerDef {
  moduleId: string;
}

interface ActionEntry {
  id: string;
  moduleId: string;
  name: string;
  description: string | null;
  kind: "tool" | "notify" | "ai" | "agent" | "webhook";
  tool: string | null;
}

interface ApprovalState {
  stepId: string;
  index: number;
  mode: StepMode;
  risk: AgentToolRisk;
  tool: string | null;
  hash: string;
  requiresReauth: boolean;
  notificationId: string | null;
  approved: boolean | null;
}

const approvalSchema = z.object({
  stepId: z.string(),
  index: z.number(),
  mode: z.enum(["auto", "suggest", "approve"]),
  risk: z.enum(["read", "write", "destructive", "external"]),
  tool: z.string().nullable(),
  hash: z.string(),
  requiresReauth: z.boolean(),
  notificationId: z.string().nullable(),
  approved: z.boolean().nullable(),
});

const eventSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  resource: z
    .object({ kind: z.enum(["mail", "note", "event", "file", "task"]), id: z.string() })
    .optional(),
  summary: z.string().optional(),
});

const storedRuleSchema = z.object({ id: z.string().nullable() }).loose();

export class StepError extends Error {
  override name = "StepError";
}

type StepOutcome =
  | {
      kind: "done";
      output: unknown;
      summary: string;
      untrusted: boolean;
      risk: AgentToolRisk | null;
      mode: StepMode;
      tool: string | null;
    }
  | {
      kind: "preview";
      preview: ToolPreview;
      output: unknown;
      risk: AgentToolRisk | null;
      mode: StepMode;
      tool: string | null;
    }
  | {
      kind: "approval";
      preview: ToolPreview;
      hash: string;
      risk: AgentToolRisk;
      mode: StepMode;
      tool: string | null;
    }
  | { kind: "agent"; agentRunId: string; mode: StepMode };

export interface AutomationServiceDeps {
  db: Database;
  logger: Logger;
  audit: AuditService;
  notifications: NotificationService;
  bus: NotificationBus;
  jobs: JobRunner;
  secrets: SecretStore;
  llm: LlmService;
  agent: AgentService;
  resources: ModuleResources;
  aiPolicy: AiPolicyService;
  /** 웹훅 보내기 대상 (ADR 056) */
  destinations: DestinationService;
  settings: () => Promise<Record<string, unknown>>;
  timezone: () => Promise<string>;
  publicOrigin: () => Promise<string | null>;
  /** 모듈이 선언한 트리거/동작 (모듈 로드 뒤에 읽는다) */
  moduleDefs: () => {
    triggers: Array<AutomationTriggerDef & { moduleId: string }>;
    actions: Array<{
      id: string;
      name: string;
      description?: string;
      tool: string;
      moduleId: string;
    }>;
  };
  /** 에이전트 도구 목록 (모듈 + 코어) */
  tools: () => Promise<AgentToolEntry[]>;
  now?: () => Date;
}

export interface MutationContext {
  reauthed: boolean;
  req: RequestInfo | null;
  sessionId: string | null;
}

export interface RuleCheck {
  rule: RuleDef;
  triggerName: string;
  /** 트리거가 외부 콘텐츠라 실행이 오염 상태로 시작한다 */
  tainted: boolean;
  steps: Array<{
    id: string;
    action: string;
    name: string;
    risk: AgentToolRisk | null;
    /** 첫 단계 기준 예상 정책 (앞 단계가 외부 콘텐츠를 읽으면 실행 때 더 엄격해질 수 있다) */
    mode: StepMode;
  }>;
}

export interface AutomationService {
  catalog: () => Promise<AutomationCatalog>;
  listRules: () => Promise<AutomationRule[]>;
  getRule: (id: string) => Promise<AutomationRule>;
  createRule: (input: unknown, m: MutationContext) => Promise<AutomationRule>;
  /** 저장하지 않고 검사만 한다 (에이전트 도구). 단계마다 예상 무인 실행 정책을 준다 */
  checkRule: (input: unknown) => Promise<RuleCheck>;
  updateRule: (id: string, input: unknown, m: MutationContext) => Promise<AutomationRule>;
  setEnabled: (id: string, enabled: boolean, m: MutationContext) => Promise<AutomationRule>;
  deleteRule: (id: string, m: MutationContext) => Promise<void>;
  issueWebhookSecret: (id: string, m: MutationContext) => Promise<{ secret: string; url: string }>;
  runNow: (id: string, m: MutationContext) => Promise<{ runId: string | null; skipped?: string }>;
  dryRun: (input: unknown, opts: { event?: Record<string, unknown> }) => Promise<DryRunResult>;
  listRuns: (q: { ruleId?: string; limit: number; status?: RunStatus }) => Promise<RunSummary[]>;
  getRun: (id: string) => Promise<RunDetail>;
  decide: (
    runId: string,
    d: {
      approved: boolean;
      via: "app" | "notification";
      reauthed: boolean;
      req?: RequestInfo | null;
    },
  ) => Promise<void>;
  stopRun: (runId: string) => Promise<void>;
  /** 모듈 트리거 이벤트 (`ctx.automation.emit`) */
  emit: (triggerId: string, event: AutomationEvent) => void;
  /** 웹훅 (`/api/hooks/:ruleId`). 인증에 실패하면 false */
  receiveWebhook: (
    ruleId: string,
    req: { headers: Record<string, string | undefined>; body: string },
  ) => Promise<{ ok: boolean; accepted: boolean }>;
  /** 버전 기록에 `automation` 출처로 남는 쓰기 (감시자 이벤트의 출처 확인용) */
  noteWrite: (path: string) => void;
  execute: (runId: string) => Promise<void>;
  tick: (ruleId: string) => Promise<void>;
  expire: () => Promise<number>;
  syncSchedules: () => Promise<void>;
  settings: () => Promise<AutomationSettings>;
  /** 테스트: 대기 중인 디바운스를 바로 실행한다 */
  flushDebounce: () => Promise<void>;
}

// ── 작은 도우미 ──

const rec = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {};

function errorText(err: unknown): string {
  if (err instanceof AppError || err instanceof StepError || err instanceof TemplateError)
    return err.message;
  if (err instanceof z.ZodError)
    return err.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "입력"}: ${i.message}`)
      .join("; ");
  if (err instanceof Error) {
    const status =
      "statusCode" in err && typeof err.statusCode === "number" ? err.statusCode : null;
    if (status === 401 || status === 403) return `LLM 인증 실패 (${status})`;
    if (status === 429) return "LLM 요청 한도 초과 (429)";
    return err.message.slice(0, 500);
  }
  return "알 수 없는 오류";
}

/** 코어 동작 입력: 변수를 채우고 스키마로 검사한다 */
function parseCore<T>(
  inputSchema: z.ZodType<T>,
  value: unknown,
  scope: TemplateScope,
  opts: RenderOptions = {},
): T {
  const p = renderInput(inputSchema, value, scope, opts);
  if (!p.success) throw new StepError(`입력이 올바르지 않습니다: ${errorText(p.error)}`);
  return p.data;
}

function summarize(v: unknown, max = 500): string {
  const t = toText(v).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 단계 출력은 크기를 줄여 저장한다 (다음 단계 템플릿용) */
function boundOutput(v: unknown): unknown {
  const t = toText(v);
  if (t.length <= MAX_OUTPUT_CHARS)
    return v === undefined ? null : JSON.parse(JSON.stringify(v ?? null));
  return { truncated: true, text: t.slice(0, MAX_OUTPUT_CHARS) };
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split(".");
  let cur = obj;
  for (const [i, p] of parts.entries()) {
    if (i === parts.length - 1) cur[p] = value;
    else {
      const next = rec(cur[p]);
      cur[p] = next;
      cur = next;
    }
  }
}

function statusOf(s: string): RunStatus {
  return RUN_STATUSES.find((x) => x === s) ?? "failed";
}

function emptyStep(step: AutomationStep, name: string): StepResult {
  return {
    id: step.id,
    action: step.action,
    name,
    status: "pending",
    mode: null,
    risk: null,
    tool: null,
    summary: null,
    error: null,
    preview: null,
    agentRunId: null,
    cost: null,
    startedAt: null,
    finishedAt: null,
  };
}

function parseSteps(raw: unknown[]): StepResult[] {
  return raw.flatMap((r) => {
    const p = stepResultSchema.safeParse(r);
    return p.success ? [p.data] : [];
  });
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const jsonSchemaOf = (s: z.ZodType): Record<string, unknown> =>
  z.toJSONSchema(s, { io: "input", unrepresentable: "any" });

const parseInput = (input: unknown): RuleDef => {
  const p = ruleInputSchema.safeParse(input);
  if (!p.success) throw new AppError(ErrorCode.ValidationFailed, errorText(p.error));
  return p.data;
};

const defOf = (row: RuleRow): RuleDef =>
  ruleInputSchema.parse({
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    trigger: { type: row.triggerType, config: row.triggerConfig },
    conditions: row.conditions,
    steps: row.steps,
    allowlist: row.allowlist,
    limits: row.limits,
    notifyOnFailure: row.notifyOnFailure,
  });

const toSummary = (r: RunRow): RunSummary => ({
  id: r.id,
  ruleId: r.ruleId,
  ruleName: r.ruleName,
  status: statusOf(r.status),
  triggerType: r.triggerType,
  triggerSummary: r.triggerSummary,
  tainted: r.tainted,
  cost: r.cost,
  error: r.error,
  approvalExpiresAt:
    r.status === "waiting_approval" ? (r.approvalExpiresAt?.toISOString() ?? null) : null,
  createdAt: r.createdAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null,
});

const values = (def: RuleDef) => ({
  name: def.name,
  description: def.description,
  enabled: def.enabled,
  triggerType: def.trigger.type,
  triggerConfig: def.trigger.config,
  conditions: def.conditions,
  steps: def.steps,
  allowlist: [...new Set(def.allowlist)],
  limits: def.limits,
  notifyOnFailure: def.notifyOnFailure,
});

const exampleEvent = (t: TriggerEntry): AutomationEvent => {
  const data: Record<string, unknown> = {};
  for (const v of t.variables) setPath(data, v.path, `(예시) ${v.label}`);
  return { data, summary: "샘플 입력" };
};

const defaultPreview = (entry: AgentToolEntry, input: unknown): ToolPreview => ({
  title: `${entry.name} 실행`,
  summary: entry.description,
  diff: truncate(toText(input), 20_000),
});

/** AI 동작의 분류 기준(`options.criteria`)에 템플릿 변수가 있는가 */
const criteriaHasVariable = (input: Record<string, unknown>): boolean => {
  const c = rec(input["options"])["criteria"];
  return typeof c === "string" && (c.includes("{{") || c.includes("}}"));
};

const agentRunIds = (steps: StepResult[]) =>
  steps.map((s) => s.agentRunId).filter((x): x is string => x !== null);

const approvalOf = (run: RunRow): ApprovalState | null => {
  const p = approvalSchema.safeParse(run.approval);
  return p.success ? p.data : null;
};

const previewOf = async (entry: AgentToolEntry, input: unknown, signal: AbortSignal) =>
  entry.preview === undefined ? defaultPreview(entry, input) : entry.preview(input, { signal });

export function createAutomationService(deps: AutomationServiceDeps): AutomationService {
  const { db, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const recent = new RecentWrites();
  const debouncers = new Map<string, { timer: NodeJS.Timeout; fire: () => Promise<void> }>();
  const controllers = new Map<string, AbortController>();

  const settings = async (): Promise<AutomationSettings> =>
    automationSettingsSchema.parse(await deps.settings().catch(() => ({})));

  const publish = (data: Record<string, unknown>) =>
    deps.bus.broadcast({
      event: "module",
      data: { moduleId: AUTOMATION_MODULE_ID, type: "run", data },
    });

  // ── 카탈로그 ──

  const triggers = (): TriggerEntry[] => [...CORE_TRIGGER_DEFS, ...deps.moduleDefs().triggers];
  const triggerOf = (id: string) => triggers().find((t) => t.id === id) ?? null;

  const actions = (): ActionEntry[] => [
    ...CORE_ACTION_DEFS.map((a) => ({
      id: a.id,
      moduleId: AUTOMATION_MODULE_ID,
      name: a.name,
      description: a.description,
      kind:
        a.id === CORE_ACTIONS.notify
          ? ("notify" as const)
          : a.id === CORE_ACTIONS.ai
            ? ("ai" as const)
            : a.id === CORE_ACTIONS.webhook
              ? ("webhook" as const)
              : ("agent" as const),
      tool: null,
    })),
    ...deps.moduleDefs().actions.map((a) => ({
      id: a.id,
      moduleId: a.moduleId,
      name: a.name,
      description: a.description ?? null,
      kind: "tool" as const,
      tool: a.tool,
    })),
  ];
  const actionOf = (id: string) => actions().find((a) => a.id === id) ?? null;

  let toolCache: { at: number; value: Promise<Map<string, AgentToolEntry>> } | null = null;
  const toolMap = (): Promise<Map<string, AgentToolEntry>> => {
    if (toolCache === null || Date.now() - toolCache.at > 10_000)
      toolCache = {
        at: Date.now(),
        value: deps.tools().then((list) => new Map(list.map((t) => [t.name, t]))),
      };
    return toolCache.value;
  };

  // ── 규칙 검증 ──

  const scheduleInfo = async (config: Record<string, unknown>) => {
    const c = scheduleConfigSchema.parse(config);
    const tz = c.timezone === "" ? await deps.timezone() : c.timezone;
    return { config: c, tz, cron: toCron(c) };
  };

  const validate = async (def: RuleDef): Promise<RuleDef> => {
    const errors: string[] = [];
    const trig = triggerOf(def.trigger.type);
    let config: Record<string, unknown> = def.trigger.config;
    if (trig === null) errors.push(`알 수 없는 트리거입니다: ${def.trigger.type}`);
    else {
      const p = trig.config.safeParse(def.trigger.config);
      if (!p.success) errors.push(`트리거 설정: ${errorText(p.error)}`);
      else config = p.data;
      if (trig.id === CORE_TRIGGERS.schedule && p.success) {
        try {
          const s = await scheduleInfo(config);
          if (s.config.timezone !== "" && !isValidTimeZone(s.config.timezone))
            errors.push(`알 수 없는 시간대입니다: ${s.config.timezone}`);
          else nextRuns(s.cron, s.tz, now(), 1);
        } catch (err) {
          errors.push(err instanceof ScheduleError ? err.message : errorText(err));
        }
      }
    }
    const triggerVars = trig?.variables.map((v) => v.path) ?? [];
    for (const c of def.conditions) {
      const e = checkRef(c.path, { triggerVars, earlierSteps: [] });
      if (e !== null) errors.push(`조건: ${e}`);
    }
    const tools = await toolMap();
    const earlier: string[] = [];
    for (const step of def.steps) {
      const label = `단계 '${step.id}'`;
      const a = actionOf(step.action);
      if (a === null) errors.push(`${label}: 알 수 없는 동작입니다 (${step.action})`);
      else if (a.kind === "tool" && (a.tool === null || !tools.has(a.tool)))
        errors.push(`${label}: 이 동작의 도구(${a.tool ?? "?"})를 지금 쓸 수 없습니다`);
      else if (a.kind === "agent") {
        const p = agentInputSchema.safeParse(step.input);
        if (!p.success) errors.push(`${label}: ${errorText(p.error)}`);
        else
          for (const t of p.data.tools)
            if (!tools.has(t)) errors.push(`${label}: 없는 도구입니다 (${t})`);
      } else if (a.kind === "webhook") {
        // 🔒 보낼 곳은 등록한 대상 ID 그대로여야 한다 (변수로 고를 수 없다, ADR 056)
        const dest = step.input["destination"];
        if (typeof dest !== "string" || dest.includes("{{"))
          errors.push(`${label}: 보낼 곳을 골라 주세요 (변수는 쓸 수 없습니다)`);
        else if ((await deps.destinations.get(dest)) === null)
          errors.push(`${label}: 등록된 보낼 곳이 아닙니다`);
      } else if (a.kind === "ai" && criteriaHasVariable(step.input)) {
        // 🔒 분류 기준은 시스템 프롬프트에 들어간다. 외부 콘텐츠(트리거 변수)가 섞이지 않게 한다
        errors.push(`${label}: 분류 기준에는 변수를 쓸 수 없습니다`);
      }
      for (const bad of malformed(step.input))
        errors.push(`${label}: 변수 형식이 올바르지 않습니다 ("${bad}")`);
      for (const r of [...refs(step.input), ...(step.when === undefined ? [] : [step.when])]) {
        const e = checkRef(r, { triggerVars, earlierSteps: earlier });
        if (e !== null) errors.push(`${label}: ${e}`);
      }
      earlier.push(step.id);
    }
    errors.push(
      ...allowlistErrors(
        def.allowlist,
        new Map([...tools].map(([k, t]) => [k, { risk: t.risk, baseRisk: t.baseRisk }])),
      ),
    );
    if (errors.length > 0)
      throw new AppError(ErrorCode.ValidationFailed, errors.slice(0, 12).join("\n"));
    return { ...def, trigger: { type: def.trigger.type, config } };
  };

  // ── 비용 ──

  const costOf = async (runIds: string[], wait = false): Promise<number | null> => {
    if (runIds.length === 0) return null;
    for (let i = 0; i < (wait ? 6 : 1); i++) {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int`, cost: sum(schema.llmUsage.cost) })
        .from(schema.llmUsage)
        .where(inArray(schema.llmUsage.runId, runIds));
      if ((row?.n ?? 0) > 0 || !wait)
        return row?.cost === null || row?.cost === undefined ? null : Number(row.cost);
      await new Promise((r) => setTimeout(r, 40));
    }
    return null;
  };

  const monthCost = async (ruleId: string): Promise<number> => {
    const [row] = await db
      .select({ c: sum(schema.automationRuns.cost) })
      .from(schema.automationRuns)
      .where(
        and(
          eq(schema.automationRuns.ruleId, ruleId),
          gte(schema.automationRuns.createdAt, monthStart(now())),
        ),
      );
    return row?.c === null || row?.c === undefined ? 0 : Number(row.c);
  };

  // ── 응답 형식 ──

  const toRule = async (row: RuleRow): Promise<AutomationRule> => {
    const def = defOf(row);
    let webhook: AutomationRule["webhook"] = null;
    if (row.triggerType === CORE_TRIGGERS.webhook) {
      const cfg = webhookConfigSchema.parse(row.triggerConfig);
      const origin = ((await deps.publicOrigin()) ?? "").replace(/\/$/, "");
      const hasSecret =
        cfg.auth === "secret"
          ? row.webhookSecretHash !== null
          : (await deps.secrets.get(WEBHOOK_SECRET_KEY(row.id))) !== null;
      webhook = { url: `${origin}/api/hooks/${row.id}`, auth: cfg.auth, hasSecret };
    }
    let next: string[] = [];
    if (row.triggerType === CORE_TRIGGERS.schedule && row.enabled) {
      try {
        const s = await scheduleInfo(row.triggerConfig);
        next = nextRuns(s.cron, s.tz, now(), 3).map((d) => d.toISOString());
      } catch {
        next = [];
      }
    }
    const [last] = await db
      .select({ status: schema.automationRuns.status })
      .from(schema.automationRuns)
      .where(eq(schema.automationRuns.ruleId, row.id))
      .orderBy(desc(schema.automationRuns.createdAt))
      .limit(1);
    return {
      id: row.id,
      ...def,
      consecutiveFailures: row.consecutiveFailures,
      disabledReason: row.disabledReason,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      lastStatus: last === undefined ? null : statusOf(last.status),
      monthCost: await monthCost(row.id),
      webhook,
      nextRuns: next,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  };

  const ruleRow = async (id: string): Promise<RuleRow> => {
    const r = await db.query.automationRules.findFirst({
      where: eq(schema.automationRules.id, id),
    });
    if (r === undefined) throw new AppError(ErrorCode.NotFound, "규칙을 찾을 수 없습니다");
    return r;
  };
  const runRow = async (id: string): Promise<RunRow> => {
    const r = await db.query.automationRuns.findFirst({ where: eq(schema.automationRuns.id, id) });
    if (r === undefined) throw new AppError(ErrorCode.NotFound, "실행 기록을 찾을 수 없습니다");
    return r;
  };

  // ── 스케줄 ──

  const applySchedule = async (row: RuleRow) => {
    if (row.triggerType === CORE_TRIGGERS.schedule && row.enabled) {
      try {
        const s = await scheduleInfo(row.triggerConfig);
        await deps.jobs.schedule(
          AUTOMATION_TICK_JOB,
          s.cron,
          { ruleId: row.id },
          { tz: s.tz, key: row.id },
        );
        return;
      } catch (err) {
        logger.warn({ ruleId: row.id, err: errorText(err) }, "automation schedule failed");
      }
    }
    await deps.jobs.unschedule(AUTOMATION_TICK_JOB, row.id).catch(() => undefined);
  };

  // ── 저장 ──

  /** 🔒 허용 목록 변경은 재인증 + 감사 로그 (T12.9). 다른 저장 경로는 없다 */
  const guardAllowlist = async (
    before: string[],
    after: string[],
    m: MutationContext,
    target: string,
  ) => {
    if (!allowlistChanged(before, after)) return;
    if (!m.reauthed)
      throw new AppError(
        ErrorCode.ReauthRequired,
        "허용 목록을 바꾸려면 본인 확인이 다시 필요합니다",
      );
    await deps.audit.record({
      action: "automation.allowlist",
      target,
      req: m.req,
      sessionId: m.sessionId,
      meta: { before, after },
    });
  };

  // ── 트리거 → 실행 ──

  const fire = async (
    rule: RuleRow,
    event: AutomationEvent,
    opts: { origin?: AutomationOrigin | null; manual?: boolean } = {},
  ): Promise<{ runId: string | null; skipped?: string }> => {
    const s = await settings();
    if (s.paused) return { runId: null, skipped: "전체 일시정지 중입니다" };
    if (!rule.enabled && opts.manual !== true) return { runId: null, skipped: "꺼진 규칙입니다" };
    const origin = opts.origin ?? null;
    // 🔒 T12.10: 자기 트리거 방지와 연쇄 깊이 제한
    if (origin !== null && origin.ruleId === rule.id) {
      logger.debug({ ruleId: rule.id }, "automation self-trigger ignored");
      return { runId: null, skipped: "같은 규칙이 만든 변경입니다" };
    }
    const depth = origin === null ? 0 : origin.depth + 1;
    if (depth > s.maxChainDepth) {
      await deps.audit.record({
        action: "automation.chain_limit",
        target: rule.id,
        success: false,
        meta: { depth, origin },
      });
      return { runId: null, skipped: "연쇄 깊이 제한" };
    }
    let def: RuleDef;
    try {
      def = defOf(rule);
    } catch {
      return { runId: null, skipped: "규칙 형식 오류" };
    }
    const trig = triggerOf(rule.triggerType);
    const tz = await deps.timezone();
    const scope: TemplateScope = {
      trigger: event.data,
      steps: {},
      now: nowScope(now(), tz),
      rule: { id: rule.id, name: rule.name },
    };
    if (!conditionsMatch(def.conditions, scope))
      return { runId: null, skipped: "조건이 맞지 않습니다" };

    const result = await db.transaction(async (tx) => {
      // 규칙마다 동시 실행 1개: 규칙 행을 잠그고 확인한다. 진행 중이면 대기열에 넣는다 (#19)
      await tx
        .select({ id: schema.automationRules.id })
        .from(schema.automationRules)
        .where(eq(schema.automationRules.id, rule.id))
        .for("update");
      const runs = tx.select({ n: sql<number>`count(*)::int` }).from(schema.automationRuns);
      const [active] = await runs.where(
        and(
          eq(schema.automationRuns.ruleId, rule.id),
          inArray(schema.automationRuns.status, ACTIVE),
        ),
      );
      const [hour] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.automationRuns)
        .where(
          and(
            eq(schema.automationRuns.ruleId, rule.id),
            ne(schema.automationRuns.status, "skipped"),
            gte(schema.automationRuns.createdAt, new Date(now().getTime() - 3_600_000)),
          ),
        );
      const pending = active?.n ?? 0;
      const reason =
        (hour?.n ?? 0) >= def.limits.maxRunsPerHour
          ? `시간당 실행 한도(${def.limits.maxRunsPerHour}회)를 넘었습니다`
          : pending > MAX_BACKLOG
            ? `대기 중인 실행이 너무 많습니다 (${MAX_BACKLOG}개)`
            : null;
      const base = {
        ruleId: rule.id,
        ruleName: rule.name,
        rule: { id: rule.id, ...def },
        triggerType: rule.triggerType,
        event: { ...event },
        triggerSummary: event.summary?.slice(0, 200) ?? null,
        tainted: trig?.untrusted ?? true,
        depth,
      };
      if (reason !== null) {
        // 건너뛴 기록은 5분에 한 번만 남긴다 (폭주 때 기록이 넘치지 않게)
        const [lately] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(schema.automationRuns)
          .where(
            and(
              eq(schema.automationRuns.ruleId, rule.id),
              eq(schema.automationRuns.status, "skipped"),
              gte(schema.automationRuns.createdAt, new Date(now().getTime() - 300_000)),
            ),
          );
        if ((lately?.n ?? 0) === 0)
          await tx.insert(schema.automationRuns).values({
            ...base,
            status: "skipped",
            error: reason,
            finishedAt: now(),
          });
        return { runId: null, skipped: reason };
      }
      const [row] = await tx
        .insert(schema.automationRuns)
        .values({ ...base, status: "queued" })
        .returning({ id: schema.automationRuns.id });
      return { runId: row?.id ?? null, waiting: pending > 0 };
    });
    if (result.runId !== null) {
      publish({ id: result.runId, status: "queued", ruleId: rule.id });
      // 앞 실행이 있으면 큐에 넣지 않는다. 앞 실행이 끝날 때 startNext가 꺼낸다
      if (!result.waiting)
        await deps.jobs.enqueue(
          AUTOMATION_RUN_JOB,
          { runId: result.runId },
          { singletonKey: `automation.run:${result.runId}` },
        );
    }
    return "skipped" in result ? { runId: null, skipped: result.skipped } : { runId: result.runId };
  };

  // ── 단계 실행 ──

  interface StepEnv {
    runId: string;
    ruleId: string | null;
    rule: RuleDef;
    scope: TemplateScope;
    tools: Map<string, AgentToolEntry>;
    signal: AbortSignal;
    dry: boolean;
    tainted: boolean;
    depth: number;
    triggerResource: ResourceRef | null;
    /** 실행 전에 남은 예산 확인 (LLM 단계) */
    checkBudget: () => Promise<void>;
  }

  /** 🔒 T12.11: 트리거 항목이 AI 금지면 LLM 단계에 넣지 않는다 */
  const checkAi = async (env: StepEnv) => {
    if (env.triggerResource === null) return;
    const v = await deps.aiPolicy.check(env.triggerResource);
    if (!v.allowed)
      throw new StepError(
        `AI 금지 항목이라 LLM 단계를 실행하지 않았습니다 (${v.reason ?? "AI 금지 폴더"})`,
      );
  };

  const withOrigin = <T>(env: StepEnv, fn: () => Promise<T>): Promise<T> =>
    automationContext.run({ ruleId: env.ruleId, runId: env.runId, depth: env.depth }, fn);

  const runTool = async (
    env: StepEnv,
    step: AutomationStep,
    action: ActionEntry,
    approvedHash: string | null,
  ): Promise<StepOutcome> => {
    const entry = action.tool === null ? undefined : env.tools.get(action.tool);
    if (entry === undefined) throw new StepError(`도구를 쓸 수 없습니다: ${action.tool ?? "?"}`);
    if (!("safeParse" in entry.inputSchema))
      throw new StepError("이 도구는 자동화 동작으로 쓸 수 없습니다");
    const parsed = renderInput(entry.inputSchema, step.input, env.scope);
    if (!parsed.success)
      throw new StepError(`입력이 올바르지 않습니다: ${errorText(parsed.error)}`);
    const input: unknown = parsed.data;
    const risk = maxRisk(entry.risk, (await entry.riskFor?.(input)) ?? "read");
    const mode = decideMode({
      risk,
      baseRisk: entry.baseRisk,
      tool: entry.name,
      allowlist: env.rule.allowlist,
      tainted: env.tainted,
    });
    const execute = async () => {
      const out = await withOrigin(env, () =>
        entry.execute(input, {
          signal: env.signal,
          runId: env.runId,
          actor: "automation",
          ...(env.dry ? { dryRun: true } : {}),
        }),
      );
      await deps.audit.record({
        action: "automation.tool",
        target: entry.name,
        meta: { runId: env.runId, ruleId: env.ruleId, step: step.id, risk, mode, dryRun: env.dry },
      });
      return {
        kind: "done" as const,
        output: out,
        summary: summarize(out),
        untrusted: entry.untrusted,
        risk,
        mode,
        tool: entry.name,
      };
    };
    if (env.dry) {
      // 🔒 T12.12: 드라이런은 read만 실제로 부르고 나머지는 미리보기만
      if (risk === "read" && entry.baseRisk === "read" && mode === "auto") return execute();
      const preview = await previewOf(entry, input, env.signal);
      return {
        kind: "preview",
        preview,
        output: { dryRun: true, preview: preview.title },
        risk,
        mode,
        tool: entry.name,
      };
    }
    if (mode === "auto") return execute();
    const preview = await previewOf(entry, input, env.signal);
    const hash = previewHash(entry.name, input, preview);
    if (approvedHash === null)
      return { kind: "approval", preview, hash, risk, mode, tool: entry.name };
    if (hash !== approvedHash)
      throw new StepError("승인한 뒤 내용이 바뀌어 실행하지 않았습니다. 규칙을 다시 실행하세요");
    return execute();
  };

  const runNotify = async (env: StepEnv, step: AutomationStep): Promise<StepOutcome> => {
    const input = parseCore(notifyInputSchema, step.input, env.scope);
    if (env.dry)
      return {
        kind: "preview",
        preview: {
          title: "알림 보내기",
          fields: [
            { label: "제목", value: input.title },
            ...(input.body === undefined
              ? []
              : [{ label: "내용", value: input.body.slice(0, 2000) }]),
          ],
        },
        output: { dryRun: true },
        risk: null,
        mode: "auto",
        tool: null,
      };
    await deps.notifications.notify({
      category: "automation.notice",
      title: input.title,
      ...(input.body === undefined ? {} : { body: input.body }),
      link: input.link ?? `/app/automation?run=${env.runId}`,
      tag: `automation.notice.${env.ruleId ?? env.runId}`,
    });
    return {
      kind: "done",
      output: { sent: true },
      summary: input.title,
      untrusted: false,
      risk: null,
      mode: "auto",
      tool: null,
    };
  };

  /**
   * 🔒 웹훅 보내기 (ADR 056): 등록한 대상으로만, 대상 ID는 변수로 바꿀 수 없다.
   * 보낼 곳이 고정이라 알림처럼 자동 실행한다 (외부 콘텐츠를 읽은 실행도 같다).
   */
  const runWebhook = async (env: StepEnv, step: AutomationStep): Promise<StepOutcome> => {
    const rawDest = step.input["destination"];
    if (typeof rawDest !== "string" || rawDest.includes("{{"))
      throw new StepError("보낼 곳은 등록한 대상을 직접 골라야 합니다");
    const input = parseCore(webhookSendInputSchema, step.input, env.scope);
    const dest = await deps.destinations.get(input.destination);
    if (dest === null) throw new StepError("보낼 곳을 찾을 수 없습니다 (지워졌을 수 있습니다)");
    let link = input.link?.trim();
    if (link?.startsWith("/")) {
      const origin = ((await deps.publicOrigin()) ?? "").replace(/\/$/, "");
      link = origin === "" ? undefined : `${origin}${link}`;
    }
    const msg = {
      title: input.title,
      message: input.message,
      link: link === "" ? undefined : link,
      payload: input.payload,
      meta: { rule: env.scope.rule, runId: env.runId },
    };
    if (env.dry)
      return {
        kind: "preview",
        preview: {
          title: `웹훅 보내기: ${dest.name}`,
          fields: [
            { label: "보낼 곳", value: `${dest.name} (${dest.kind})` },
            ...(msg.title === undefined ? [] : [{ label: "제목", value: msg.title }]),
            ...(msg.message === undefined
              ? []
              : [{ label: "메시지", value: msg.message.slice(0, 2000) }]),
            ...(msg.link === undefined ? [] : [{ label: "링크", value: msg.link }]),
          ],
          ...(msg.payload === undefined
            ? {}
            : { diff: truncate(JSON.stringify(msg.payload, null, 2), 4000) }),
        },
        output: { dryRun: true },
        risk: null,
        mode: "auto",
        tool: null,
      };
    let status: number;
    try {
      status = (await deps.destinations.send(dest.id, msg, env.signal)).status;
    } catch (err) {
      await deps.audit.record({
        action: "automation.webhook.send",
        target: dest.id,
        success: false,
        meta: { runId: env.runId, ruleId: env.ruleId, step: step.id, kind: dest.kind },
      });
      throw new StepError(errorText(err));
    }
    await deps.audit.record({
      action: "automation.webhook.send",
      target: dest.id,
      meta: { runId: env.runId, ruleId: env.ruleId, step: step.id, kind: dest.kind, status },
    });
    return {
      kind: "done",
      output: { sent: true, status, destination: dest.name },
      summary: `${dest.name}로 보냄 (HTTP ${status})`,
      untrusted: false,
      risk: null,
      mode: "auto",
      tool: null,
    };
  };

  const runAi = async (env: StepEnv, step: AutomationStep): Promise<StepOutcome> => {
    if (criteriaHasVariable(step.input)) throw new StepError("분류 기준에는 변수를 쓸 수 없습니다");
    const input = parseCore(aiInputSchema, step.input, env.scope);
    await checkAi(env);
    await env.checkBudget();
    let text: string;
    let title = input.title ?? env.rule.name;
    let kind: "mail" | "note" = "note";
    let label: string | undefined = "자동화 입력";
    if (input.target !== undefined) {
      const v = await deps.aiPolicy.check(input.target);
      if (!v.allowed) throw new StepError(`AI 금지 항목입니다 (${v.reason ?? ""})`);
      const content = await deps.resources.read(input.target, { signal: env.signal });
      if (content === null) throw new StepError("대상을 찾을 수 없습니다");
      if (content.scope !== undefined && !(await deps.aiPolicy.check(content.scope)).allowed)
        throw new StepError("AI 금지 항목입니다");
      text = content.text;
      title = content.title;
      kind = input.target.kind;
      label = undefined;
    } else text = input.text ?? "";
    if (text.trim() === "") throw new StepError("AI에 넘길 내용이 비어 있습니다");
    const tz = await deps.timezone();
    const def = AI_ACTIONS[input.action];
    const plan = planAction(input.action, input.options, {
      kind,
      title,
      text,
      today: String(nowScope(now(), tz)["date"]),
      tz,
      labels: Array.isArray(input.options["labels"])
        ? input.options["labels"].filter((x): x is string => typeof x === "string")
        : [],
      ...(label === undefined ? {} : { label }),
    });
    const m = await deps.llm.getModel(plan.purpose, {
      feature: `automation:${env.ruleId ?? "dry-run"}`,
      runId: env.runId,
    });
    let output: Record<string, unknown>;
    if (def.structured === null) {
      const r = await generateText({
        model: m.model,
        instructions: plan.system,
        prompt: plan.prompt,
        maxOutputTokens: plan.maxOutputTokens,
        abortSignal: env.signal,
        maxRetries: 1,
      });
      output = { text: r.text.trim() };
    } else {
      const labels = Array.isArray(input.options["labels"])
        ? input.options["labels"].filter((x): x is string => typeof x === "string")
        : [];
      // 대화형 AI 액션과 같은 규칙: 형식 오류는 한 번 더, 잘림은 바로 실패 (#19)
      const res = await generateStructured({
        model: m.model,
        plan,
        kind: def.structured,
        labels,
        signal: env.signal,
      });
      if (res.kind === "extract")
        output = {
          data: res.data,
          tasks: res.data.items.filter((i) => i.type === "task"),
          events: res.data.items.filter((i) => i.type === "event"),
        };
      else
        output = {
          data: res.kind === "classify" ? res.data : null,
          label: res.kind === "classify" ? res.data.label : null,
        };
    }
    return {
      kind: "done",
      output,
      summary: summarize(output),
      untrusted: false,
      risk: "read",
      mode: "auto",
      tool: null,
    };
  };

  const runAgent = async (env: StepEnv, step: AutomationStep): Promise<StepOutcome> => {
    // 외부 콘텐츠로 시작한 실행이면 변수 값을 <untrusted_content>로 감싸 프롬프트에 넣는다
    const input = parseCore(
      agentInputSchema,
      step.input,
      env.scope,
      env.tainted
        ? {
            wrap: (p, t) =>
              p.startsWith("trigger.") || p.startsWith("steps.") ? wrapUntrusted(p, t) : t,
          }
        : {},
    );
    const scoped =
      input.tools.length === 0
        ? [...env.tools.values()]
            .filter((t) => t.risk === "read" && t.baseRisk === "read")
            .map((t) => t.name)
        : input.tools;
    const modes = scoped.flatMap((name) => {
      const t = env.tools.get(name);
      if (t === undefined) return [];
      const mode = decideMode({
        risk: t.risk,
        baseRisk: t.baseRisk,
        tool: name,
        allowlist: env.rule.allowlist,
        tainted: env.tainted,
      });
      return [{ name, mode }];
    });
    if (env.dry)
      return {
        kind: "preview",
        preview: {
          title: "에이전트 실행 (드라이런에서는 실행하지 않음)",
          summary: "도구 범위와 각 도구의 무인 실행 정책입니다",
          diff: input.prompt.slice(0, 4000),
          fields: modes.map((x) => ({ label: x.name, value: x.mode })),
        },
        output: { dryRun: true, text: "(드라이런: 에이전트 답변 자리)" },
        risk: null,
        mode: "auto",
        tool: null,
      };
    await checkAi(env);
    await env.checkBudget();
    const { runId: agentRunId } = await deps.agent.startAutomation({
      text: input.prompt,
      title: `⚡ ${env.rule.name}`,
      origin: { kind: "automation", ruleId: env.ruleId, runId: env.runId, depth: env.depth },
      toolScope: scoped,
      // 허용 목록 중 write 도구만 (실행 때 gateFor가 다시 확인한다)
      autoAllow: env.rule.allowlist.filter((n) => {
        const t = env.tools.get(n);
        return t !== undefined && t.risk === "write" && t.baseRisk === "write";
      }),
      tainted: env.tainted,
    });
    return { kind: "agent", agentRunId, mode: "auto" };
  };

  const runStep = async (
    env: StepEnv,
    step: AutomationStep,
    approvedHash: string | null,
  ): Promise<StepOutcome> => {
    const action = actionOf(step.action);
    if (action === null) throw new StepError(`알 수 없는 동작입니다: ${step.action}`);
    switch (action.kind) {
      case "notify":
        return runNotify(env, step);
      case "webhook":
        return runWebhook(env, step);
      case "ai":
        return runAi(env, step);
      case "agent":
        return runAgent(env, step);
      default:
        return runTool(env, step, action, approvedHash);
    }
  };

  const nameOf = (step: AutomationStep) => step.name ?? actionOf(step.action)?.name ?? step.action;

  // ── 실행 마무리 ──

  /** 진행 중인 실행이 없으면 대기열에서 가장 오래된 실행을 꺼낸다. 꺼진 규칙의 대기열은 건너뛴다 */
  const startNext = async (ruleId: string) => {
    const r = schema.automationRuns;
    const [busy] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(r)
      .where(and(eq(r.ruleId, ruleId), inArray(r.status, BUSY)));
    if ((busy?.n ?? 0) > 0) return;
    const rule = await db.query.automationRules.findFirst({
      where: eq(schema.automationRules.id, ruleId),
    });
    if (rule?.enabled !== true) {
      const dropped = await db
        .update(r)
        .set({ status: "skipped", error: "규칙이 꺼져 실행하지 않았습니다", finishedAt: now() })
        .where(and(eq(r.ruleId, ruleId), eq(r.status, "queued"), isNull(r.startedAt)))
        .returning({ id: r.id });
      for (const d of dropped) publish({ id: d.id, status: "skipped", ruleId });
    }
    const [next] = await db
      .select({ id: r.id })
      .from(r)
      .where(and(eq(r.ruleId, ruleId), eq(r.status, "queued")))
      .orderBy(asc(r.createdAt))
      .limit(1);
    if (next === undefined) return;
    await deps.jobs.enqueue(
      AUTOMATION_RUN_JOB,
      { runId: next.id },
      { singletonKey: `automation.run:${next.id}:next` },
    );
  };

  const finishRun = async (runId: string, status: RunStatus, error: string | null) => {
    const run = await runRow(runId);
    const steps = parseSteps(run.steps);
    const cost = await costOf([run.id, ...agentRunIds(steps)], true);
    await db
      .update(schema.automationRuns)
      .set({ status, error, cost, finishedAt: now(), approval: null, approvalExpiresAt: null })
      .where(eq(schema.automationRuns.id, runId));
    controllers.delete(runId);
    publish({ id: runId, status, ruleId: run.ruleId });
    await deps.audit.record({
      action: "automation.run",
      target: run.ruleId ?? run.id,
      success: status === "completed",
      meta: { runId, status, error, cost, trigger: run.triggerType, tainted: run.tainted },
    });
    if (run.ruleId === null) return;
    const rule = await db.query.automationRules.findFirst({
      where: eq(schema.automationRules.id, run.ruleId),
    });
    if (rule === undefined) return;
    if (status === "failed") {
      const s = await settings();
      // 실패 횟수는 원자적으로 센다 (실행이 이어서 끝나도 놓치지 않게)
      const [counted] = await db
        .update(schema.automationRules)
        .set({
          consecutiveFailures: sql`${schema.automationRules.consecutiveFailures} + 1`,
          lastRunAt: now(),
        })
        .where(eq(schema.automationRules.id, rule.id))
        .returning({ failures: schema.automationRules.consecutiveFailures });
      const failures = counted?.failures ?? rule.consecutiveFailures + 1;
      const off = failures >= s.maxConsecutiveFailures && rule.enabled;
      if (off) {
        const [updated] = await db
          .update(schema.automationRules)
          .set({ enabled: false, disabledReason: `연속 ${failures}회 실패로 자동으로 껐습니다` })
          .where(eq(schema.automationRules.id, rule.id))
          .returning();
        if (updated !== undefined) await applySchedule(updated);
      }
      if (off || rule.notifyOnFailure)
        await deps.notifications
          .notify({
            category: "automation.failed",
            title: off ? `자동화를 껐습니다: ${rule.name}` : `자동화 실패: ${rule.name}`,
            body: off
              ? `연속 ${failures}회 실패했습니다. 마지막 오류: ${error ?? ""}`.slice(0, 500)
              : (error ?? "").slice(0, 500),
            link: `/app/automation?run=${runId}`,
            severity: "error",
            // 꺼짐 알림은 실패 알림과 묶이지 않게 tag를 따로 둔다
            tag: off ? `automation.disabled.${rule.id}` : `automation.failed.${rule.id}`,
          })
          .catch(() => undefined);
      if (off)
        await deps.audit.record({
          action: "automation.auto_disable",
          target: rule.id,
          meta: { failures, error },
        });
    } else {
      await db
        .update(schema.automationRules)
        .set({ lastRunAt: now(), ...(status === "completed" ? { consecutiveFailures: 0 } : {}) })
        .where(eq(schema.automationRules.id, rule.id));
    }
    await startNext(rule.id).catch((err: unknown) =>
      logger.warn({ ruleId: rule.id, err: errorText(err) }, "automation backlog start failed"),
    );
  };

  // ── 실행 ──

  const execute = async (runId: string) => {
    let run = await runRow(runId);
    if (run.status !== "queued") return;
    const { ruleId: owner, startedAt } = run;
    const started = await db.transaction(async (tx) => {
      const r = schema.automationRuns;
      if (owner !== null) {
        // 같은 규칙의 다른 실행이 진행 중이면 기다린다 (그 실행이 끝날 때 startNext가 다시 부른다)
        await tx
          .select({ id: schema.automationRules.id })
          .from(schema.automationRules)
          .where(eq(schema.automationRules.id, owner))
          .for("update");
        const [busy] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(r)
          .where(and(eq(r.ruleId, owner), ne(r.id, runId), inArray(r.status, BUSY)));
        if ((busy?.n ?? 0) > 0) return false;
      }
      const rows = await tx
        .update(r)
        .set({ status: "running", startedAt: startedAt ?? now() })
        .where(and(eq(r.id, runId), eq(r.status, "queued")))
        .returning({ id: r.id });
      return rows.length > 0;
    });
    if (!started) return;
    run = await runRow(runId);
    if (run.status !== "running") return;
    publish({ id: runId, status: "running", ruleId: run.ruleId });

    let rule: RuleDef;
    try {
      rule = ruleInputSchema.parse(run.rule);
    } catch {
      await finishRun(runId, "failed", "규칙 형식이 올바르지 않습니다");
      return;
    }
    const ruleId = storedRuleSchema.parse(run.rule).id;
    const event = eventSchema.parse(run.event);
    const elapsed = now().getTime() - (run.startedAt ?? now()).getTime();
    const remaining = rule.limits.maxDurationSec * 1000 - elapsed;
    if (remaining <= 0) {
      await finishRun(runId, "failed", "실행 시간 상한을 넘었습니다");
      return;
    }
    const ac = new AbortController();
    controllers.set(runId, ac);
    const timer = setTimeout(
      () => ac.abort(new StepError("실행 시간 상한을 넘었습니다")),
      remaining,
    );
    timer.unref();

    const steps = parseSteps(run.steps);
    const outputs = { ...run.outputs };
    let tainted = run.tainted;
    const scope: TemplateScope = {
      trigger: event.data,
      steps: outputs,
      // 승인 대기 뒤에도 같은 값이 나오도록 실행을 만든 시각을 쓴다
      now: nowScope(run.createdAt, await deps.timezone()),
      rule: { id: ruleId, name: rule.name },
    };
    const env: StepEnv = {
      runId,
      ruleId,
      rule,
      scope,
      tools: await toolMap(),
      signal: ac.signal,
      dry: false,
      tainted,
      depth: run.depth,
      triggerResource: event.resource ?? null,
      checkBudget: async () => {
        const spent = (await costOf([runId, ...agentRunIds(steps)])) ?? 0;
        if (rule.limits.maxCostPerRun !== null && spent >= rule.limits.maxCostPerRun)
          throw new StepError("실행 1회 비용 상한을 넘었습니다");
        if (rule.limits.monthlyBudget !== null && ruleId !== null) {
          const month = (await monthCost(ruleId)) + spent;
          if (month >= rule.limits.monthlyBudget)
            throw new StepError("이 규칙의 월 예산을 넘었습니다");
        }
      },
    };
    const save = async (
      cursor: number,
      extra: Partial<typeof schema.automationRuns.$inferInsert> = {},
    ) => {
      await db
        .update(schema.automationRuns)
        .set({ cursor, steps, outputs, tainted, ...extra })
        .where(eq(schema.automationRuns.id, runId));
    };
    const approval = approvalOf(run);
    try {
      for (let i = run.cursor; i < rule.steps.length; i++) {
        if (ac.signal.aborted)
          throw ac.signal.reason instanceof Error
            ? ac.signal.reason
            : new StepError("중지되었습니다");
        const step = rule.steps[i];
        if (step === undefined) break;
        const res = steps[i] ?? emptyStep(step, nameOf(step));
        steps[i] = res;
        const gate = stepWhen(step, scope);
        if (!gate.run) {
          Object.assign(res, {
            status: "skipped",
            summary: gate.reason,
            finishedAt: now().toISOString(),
          });
          await save(i + 1);
          continue;
        }
        res.status = "running";
        res.startedAt ??= now().toISOString();
        env.tainted = tainted;
        const approvedHash =
          approval !== null && approval.stepId === step.id && approval.approved === true
            ? approval.hash
            : null;
        let out: StepOutcome;
        try {
          out = await runStepStateful(env, step, approvedHash);
        } catch (err) {
          Object.assign(res, {
            status: "failed",
            error: errorText(err),
            finishedAt: now().toISOString(),
          });
          await save(i);
          throw err;
        }
        if (out.kind === "approval") {
          const s = await settings();
          const expiresAt = new Date(now().getTime() + s.approvalExpiryHours * 3_600_000);
          Object.assign(res, {
            status: "waiting",
            mode: out.mode,
            risk: out.risk,
            tool: out.tool,
            preview: out.preview,
          });
          const state: ApprovalState = {
            stepId: step.id,
            index: i,
            mode: out.mode,
            risk: out.risk,
            tool: out.tool,
            hash: out.hash,
            requiresReauth: out.mode === "approve",
            notificationId: null,
            approved: null,
          };
          await save(i, {
            status: "waiting_approval",
            approval: { ...state },
            approvalExpiresAt: expiresAt,
          });
          publish({ id: runId, status: "waiting_approval", ruleId });
          const n = await deps.notifications
            .notify({
              category: "automation.approval",
              title: `${out.mode === "suggest" ? "제안" : "승인 요청"}: ${out.preview.title}`,
              body:
                out.mode === "approve"
                  ? `${rule.name} · 본인 확인이 필요해 앱에서 승인해야 합니다`
                  : `${rule.name} · ${out.preview.summary ?? res.name}`.slice(0, 300),
              link: `/app/automation?run=${runId}`,
              severity: out.mode === "suggest" ? "info" : "warning",
              tag: `automation.approval.${runId}`,
              actions:
                out.mode === "approve"
                  ? [{ id: "reject", title: "거부" }]
                  : [
                      { id: "approve", title: "승인" },
                      { id: "reject", title: "거부" },
                    ],
            })
            .catch(() => null);
          if (n !== null && "id" in n)
            await db
              .update(schema.automationRuns)
              .set({ approval: { ...state, notificationId: n.id } })
              .where(eq(schema.automationRuns.id, runId));
          return;
        }
        if (out.kind === "agent") {
          // 에이전트 run이 끝나면 onAgentFinished가 이어 간다. 상태는 시작 전에 저장해 두었다
          await db
            .update(schema.automationRuns)
            .set({ agentRunId: out.agentRunId })
            .where(
              and(
                eq(schema.automationRuns.id, runId),
                eq(schema.automationRuns.status, "waiting_agent"),
              ),
            );
          return;
        }
        if (out.kind === "preview") throw new StepError("내부 오류: 실행 중 미리보기");
        Object.assign(res, {
          status: "done",
          mode: out.mode,
          risk: out.risk,
          tool: out.tool,
          summary: out.summary,
          error: null,
          finishedAt: now().toISOString(),
        });
        outputs[step.id] = boundOutput(out.output);
        if (out.untrusted) tainted = true;
        await save(i + 1, { approval: null, approvalExpiresAt: null });
      }
      await save(rule.steps.length);
      await finishRun(runId, "completed", null);
    } catch (err) {
      const current = await runRow(runId).catch(() => null);
      if (current?.status === "stopped") return;
      await finishRun(runId, "failed", errorText(err));
    } finally {
      clearTimeout(timer);
      controllers.delete(runId);
    }
  };

  // 에이전트 단계: 시작 전에 waiting_agent로 저장한다 (runAgent는 runStep 안에서 불리므로 감싼다)
  const baseRunAgent = runAgent;
  const runAgentWithState = async (env: StepEnv, step: AutomationStep): Promise<StepOutcome> => {
    if (env.dry) return baseRunAgent(env, step);
    const run = await runRow(env.runId);
    const steps = parseSteps(run.steps);
    const i = ruleInputSchema.parse(run.rule).steps.findIndex((s) => s.id === step.id);
    const res = steps[i] ?? emptyStep(step, nameOf(step));
    steps[i] = {
      ...res,
      status: "running",
      mode: "auto",
      startedAt: res.startedAt ?? now().toISOString(),
    };
    await db
      .update(schema.automationRuns)
      .set({ status: "waiting_agent", cursor: i, steps, tainted: env.tainted })
      .where(eq(schema.automationRuns.id, env.runId));
    publish({ id: env.runId, status: "waiting_agent", ruleId: env.ruleId });
    return baseRunAgent(env, step);
  };

  const onAgentFinished = async (agentRunId: string, outcome: AgentRunOutcome) => {
    const agentRun = await db.query.agentRuns.findFirst({
      where: eq(schema.agentRuns.id, agentRunId),
    });
    const origin = z
      .object({ kind: z.literal("automation"), runId: z.uuid() })
      .safeParse(agentRun?.origin);
    if (!origin.success) return;
    const run = await db.query.automationRuns.findFirst({
      where: eq(schema.automationRuns.id, origin.data.runId),
    });
    if (run?.status !== "waiting_agent") return;
    const steps = parseSteps(run.steps);
    const res = steps[run.cursor];
    const rule = ruleInputSchema.parse(run.rule);
    const step = rule.steps[run.cursor];
    if (res === undefined || step === undefined) return;
    const ok = outcome.status === "completed";
    steps[run.cursor] = {
      ...res,
      status: ok ? "done" : "failed",
      agentRunId,
      summary: ok ? summarize(outcome.text) : null,
      error: ok ? null : (outcome.error ?? "에이전트 실행이 끝나지 않았습니다"),
      cost: await costOf([agentRunId], true),
      finishedAt: now().toISOString(),
    };
    const outputs = {
      ...run.outputs,
      [step.id]: boundOutput({ text: outcome.text, status: outcome.status, runId: agentRunId }),
    };
    const updated = await db
      .update(schema.automationRuns)
      .set({
        steps,
        outputs,
        agentRunId: null,
        // 에이전트가 외부 콘텐츠를 읽었으면 이후 단계도 오염으로 본다
        tainted: run.tainted || agentRun?.tainted === true,
        ...(ok ? { status: "queued", cursor: run.cursor + 1 } : {}),
      })
      .where(
        and(
          eq(schema.automationRuns.id, run.id),
          eq(schema.automationRuns.status, "waiting_agent"),
        ),
      )
      .returning({ id: schema.automationRuns.id });
    if (updated.length === 0) return;
    if (!ok) {
      await finishRun(run.id, "failed", `에이전트 단계 실패: ${outcome.error ?? outcome.status}`);
      return;
    }
    await deps.jobs.enqueue(
      AUTOMATION_RUN_JOB,
      { runId: run.id },
      { singletonKey: `automation.run:${run.id}:${run.cursor + 1}` },
    );
  };
  deps.agent.onFinished(onAgentFinished);

  const stepDispatch = runStep;
  // runStep의 에이전트 분기를 상태 저장 버전으로 바꾼다
  const runStepStateful = async (
    env: StepEnv,
    step: AutomationStep,
    approvedHash: string | null,
  ) => {
    const action = actionOf(step.action);
    if (action?.kind === "agent") return runAgentWithState(env, step);
    return stepDispatch(env, step, approvedHash);
  };

  const decide: AutomationService["decide"] = async (runId, d) => {
    const run = await runRow(runId);
    const a = approvalOf(run);
    if (run.status !== "waiting_approval" || a === null || a.approved !== null)
      throw new AppError(ErrorCode.Conflict, "이미 처리되었거나 승인 대기 중이 아닙니다");
    if (run.approvalExpiresAt !== null && run.approvalExpiresAt.getTime() < now().getTime()) {
      await expireRun(run);
      throw new AppError(ErrorCode.Conflict, "승인 기한이 지났습니다");
    }
    // 🔒 destructive/external은 앱에서 재인증한 뒤에만 승인된다 (알림 버튼은 거부만)
    if (d.approved && a.requiresReauth) {
      if (d.via !== "app")
        throw new AppError(ErrorCode.Forbidden, "이 작업은 앱에서 본인 확인 후 승인해야 합니다");
      if (!d.reauthed)
        throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
    }
    await deps.audit.record({
      action: "automation.approval.decide",
      target: `${a.tool ?? a.stepId}:${runId}`,
      req: d.req ?? null,
      meta: {
        runId,
        ruleId: run.ruleId,
        approved: d.approved,
        via: d.via,
        risk: a.risk,
        mode: a.mode,
      },
    });
    if (a.notificationId !== null)
      await deps.notifications.markRead(a.notificationId).catch(() => false);
    if (d.approved) {
      const res = await db
        .update(schema.automationRuns)
        .set({ status: "queued", approval: { ...a, approved: true } })
        .where(
          and(
            eq(schema.automationRuns.id, runId),
            eq(schema.automationRuns.status, "waiting_approval"),
          ),
        )
        .returning({ id: schema.automationRuns.id });
      if (res.length === 0) throw new AppError(ErrorCode.Conflict, "이미 처리되었습니다");
      publish({ id: runId, status: "queued", ruleId: run.ruleId });
      await deps.jobs.enqueue(
        AUTOMATION_RUN_JOB,
        { runId },
        { singletonKey: `automation.run:${runId}:approved` },
      );
      return;
    }
    const steps = parseSteps(run.steps);
    const res = steps[a.index];
    if (res !== undefined)
      steps[a.index] = { ...res, status: "rejected", finishedAt: now().toISOString() };
    await db
      .update(schema.automationRuns)
      .set({ steps })
      .where(eq(schema.automationRuns.id, runId));
    await finishRun(runId, "rejected", null);
  };

  const expireRun = async (run: RunRow) => {
    const a = approvalOf(run);
    const steps = parseSteps(run.steps);
    if (a !== null) {
      const res = steps[a.index];
      if (res !== undefined)
        steps[a.index] = { ...res, status: "expired", finishedAt: now().toISOString() };
      if (a.notificationId !== null)
        await deps.notifications.markRead(a.notificationId).catch(() => false);
    }
    await db
      .update(schema.automationRuns)
      .set({ steps })
      .where(eq(schema.automationRuns.id, run.id));
    await finishRun(run.id, "expired", "승인 기한이 지나 실행하지 않았습니다");
  };

  deps.notifications.registerActionHandler("automation.approval", async (_nid, actionId, info) => {
    const id = /^automation\.approval\.([0-9a-f-]{36})$/i.exec(info.tag ?? "")?.[1];
    if (id === undefined) return;
    await decide(id, {
      approved: actionId === "approve",
      via: "notification",
      reauthed: false,
    }).catch((err: unknown) =>
      logger.warn({ err: errorText(err) }, "automation approval via notification failed"),
    );
  });

  // ── 트리거 이벤트 ──

  const emit: AutomationService["emit"] = (triggerId, event) => {
    // 같은 비동기 문맥(자동화 단계 안)에서 생긴 이벤트, 또는 자동화가 방금 쓴 경로의 이벤트는 출처를 붙인다
    const fromPath =
      event.resource !== undefined &&
      (event.resource.kind === "file" || event.resource.kind === "note")
        ? recent.get(event.resource.id)
        : null;
    const origin = automationContext.getStore() ?? fromPath;
    void (async () => {
      if ((await settings()).paused) return;
      const trig = triggerOf(triggerId);
      if (trig === null) return;
      const rules = await db
        .select()
        .from(schema.automationRules)
        .where(
          and(
            eq(schema.automationRules.triggerType, triggerId),
            eq(schema.automationRules.enabled, true),
          ),
        );
      for (const rule of rules) {
        const cfg = trig.config.safeParse(rule.triggerConfig);
        if (!cfg.success) continue;
        if (trig.matches !== undefined && !trig.matches(cfg.data, event)) continue;
        const deb = trig.debounce?.(cfg.data, event) ?? null;
        const go = async () => {
          const fresh = await db.query.automationRules.findFirst({
            where: eq(schema.automationRules.id, rule.id),
          });
          if (fresh?.enabled === true) await fire(fresh, event, { origin });
        };
        if (deb !== null && deb.ms > 0) {
          const key = `${rule.id}:${deb.key}`;
          const prev = debouncers.get(key);
          if (prev !== undefined) clearTimeout(prev.timer);
          const timer = setTimeout(() => {
            debouncers.delete(key);
            void go().catch((err: unknown) =>
              logger.warn({ err: errorText(err) }, "automation fire failed"),
            );
          }, deb.ms);
          timer.unref();
          debouncers.set(key, { timer, fire: go });
          continue;
        }
        await go();
      }
    })().catch((err: unknown) =>
      logger.warn({ err: errorText(err), triggerId }, "automation emit failed"),
    );
  };

  // ── 드라이런 ──

  const dryRun: AutomationService["dryRun"] = async (input, opts) => {
    const def = await validate(parseInput(input));
    const trig = triggerOf(def.trigger.type);
    if (trig === null) throw new AppError(ErrorCode.ValidationFailed, "알 수 없는 트리거입니다");
    let event: AutomationEvent;
    let source: DryRunResult["event"]["source"];
    if (opts.event !== undefined) {
      event = { data: opts.event, summary: "직접 넣은 입력" };
      source = "custom";
    } else {
      const cfg = trig.config.parse(def.trigger.config);
      const recentEvents = await trig.samples?.(cfg, { limit: 1 }).catch(() => []);
      const first = recentEvents?.[0];
      if (first !== undefined) {
        event = first;
        source = "recent";
      } else {
        event =
          trig.id === CORE_TRIGGERS.schedule
            ? {
                data: {
                  schedule: {
                    at: now().toISOString(),
                    ...nowScope(now(), await deps.timezone()),
                  },
                },
                summary: "예약 실행 (지금 시각)",
              }
            : exampleEvent(trig);
        source = "sample";
      }
    }
    const runId = randomUUID();
    const tz = await deps.timezone();
    const outputs: Record<string, unknown> = {};
    const scope: TemplateScope = {
      trigger: event.data,
      steps: outputs,
      now: nowScope(now(), tz),
      rule: { id: "dry-run", name: def.name },
    };
    const results: StepResult[] = [];
    const env: StepEnv = {
      runId,
      ruleId: null,
      rule: def,
      scope,
      tools: await toolMap(),
      signal: AbortSignal.timeout(def.limits.maxDurationSec * 1000),
      dry: true,
      tainted: trig.untrusted,
      depth: 0,
      triggerResource: event.resource ?? null,
      checkBudget: () => Promise.resolve(),
    };
    let error: string | null = null;
    for (const step of def.steps) {
      const res = emptyStep(step, nameOf(step));
      results.push(res);
      if (error !== null) {
        res.status = "skipped";
        continue;
      }
      const gate = stepWhen(step, scope);
      if (!gate.run) {
        Object.assign(res, { status: "skipped", summary: gate.reason });
        continue;
      }
      try {
        const out = await stepDispatch(env, step, null);
        if (out.kind === "done") {
          Object.assign(res, {
            status: "done",
            mode: out.mode,
            risk: out.risk,
            tool: out.tool,
            summary: out.summary,
          });
          outputs[step.id] = boundOutput(out.output);
          if (out.untrusted) env.tainted = true;
        } else if (out.kind === "preview") {
          Object.assign(res, {
            status: "preview",
            mode: out.mode,
            risk: out.risk,
            tool: out.tool,
            preview: out.preview,
          });
          outputs[step.id] = out.output;
        }
      } catch (err) {
        error = errorText(err);
        Object.assign(res, { status: "failed", error });
      }
    }
    return {
      ok: error === null,
      event: { source, data: event.data, summary: event.summary ?? null },
      conditionsMatched: conditionsMatch(def.conditions, scope),
      tainted: env.tainted,
      steps: results,
      cost: await costOf([runId], true),
      error,
    };
  };

  const service: AutomationService = {
    settings,
    catalog: async () => {
      const tools = await toolMap();
      const dests = await deps.destinations.list();
      const coreSchema = (id: string) => {
        const s = jsonSchemaOf(CORE_ACTION_DEFS.find((d) => d.id === id)?.input ?? z.object({}));
        if (id !== CORE_ACTIONS.webhook) return s;
        // 보낼 곳은 등록한 대상 중에서 고른다 (화면은 oneOf를 선택 상자로 그린다)
        const props = rec(s["properties"]);
        return {
          ...s,
          properties: {
            ...props,
            destination: {
              ...rec(props["destination"]),
              oneOf: dests.map((d) => ({ const: d.id, title: `${d.name} (${d.kind})` })),
            },
          },
        };
      };
      return {
        triggers: triggers().map((t) => ({
          id: t.id,
          moduleId: t.moduleId,
          name: t.name,
          description: t.description ?? null,
          untrusted: t.untrusted,
          configSchema: jsonSchemaOf(t.config),
          variables: t.variables,
          samples: t.samples !== undefined,
        })),
        actions: actions().flatMap((a): AutomationCatalog["actions"] => {
          if (a.kind !== "tool")
            return [
              {
                id: a.id,
                moduleId: a.moduleId,
                name: a.name,
                description: a.description,
                tool: null,
                risk: a.kind === "notify" || a.kind === "webhook" ? null : ("read" as const),
                inputSchema: coreSchema(a.id),
              },
            ];
          const t = a.tool === null ? undefined : tools.get(a.tool);
          if (t === undefined || !("safeParse" in t.inputSchema)) return [];
          return [
            {
              id: a.id,
              moduleId: a.moduleId,
              name: a.name,
              description: a.description ?? t.description,
              tool: t.name,
              risk: t.risk,
              inputSchema: jsonSchemaOf(t.inputSchema),
            },
          ];
        }),
        tools: [...tools.values()].map((t) => ({
          name: t.name,
          description: t.description,
          risk: t.risk,
          source: t.source,
        })),
        paused: (await settings()).paused,
      };
    },

    listRules: async () => {
      const rows = await db
        .select()
        .from(schema.automationRules)
        .orderBy(desc(schema.automationRules.createdAt));
      return Promise.all(rows.map(toRule));
    },
    getRule: async (id) => toRule(await ruleRow(id)),

    createRule: async (input, m) => {
      const def = await validate(parseInput(input));
      await guardAllowlist([], def.allowlist, m, "new");
      const [row] = await db.insert(schema.automationRules).values(values(def)).returning();
      if (row === undefined) throw new Error("rule insert failed");
      await deps.audit.record({
        action: "automation.rule.create",
        target: row.id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { name: def.name, trigger: def.trigger.type, steps: def.steps.map((s) => s.action) },
      });
      await applySchedule(row);
      return toRule(row);
    },

    checkRule: async (input) => {
      const def = await validate(parseInput(input));
      const tools = await toolMap();
      const trig = triggerOf(def.trigger.type);
      const tainted = trig?.untrusted === true;
      return {
        rule: def,
        triggerName: trig?.name ?? def.trigger.type,
        tainted,
        steps: def.steps.map((s) => {
          const a = actionOf(s.action);
          const entry = a?.kind === "tool" && a.tool !== null ? tools.get(a.tool) : undefined;
          return {
            id: s.id,
            action: s.action,
            name: s.name ?? a?.name ?? s.action,
            risk: entry?.risk ?? null,
            mode:
              entry === undefined
                ? "auto"
                : decideMode({
                    risk: entry.risk,
                    baseRisk: entry.baseRisk,
                    tool: entry.name,
                    allowlist: def.allowlist,
                    tainted,
                  }),
          };
        }),
      };
    },

    updateRule: async (id, input, m) => {
      const before = await ruleRow(id);
      const def = await validate(parseInput(input));
      await guardAllowlist(before.allowlist, def.allowlist, m, id);
      const switchedTrigger = before.triggerType !== def.trigger.type;
      const [row] = await db
        .update(schema.automationRules)
        .set({
          ...values(def),
          updatedAt: now(),
          // 다시 켜면 연속 실패 횟수와 꺼진 이유를 지운다
          ...(def.enabled && !before.enabled
            ? { consecutiveFailures: 0, disabledReason: null }
            : {}),
          ...(switchedTrigger ? { webhookSecretHash: null } : {}),
        })
        .where(eq(schema.automationRules.id, id))
        .returning();
      if (row === undefined) throw new AppError(ErrorCode.NotFound, "규칙을 찾을 수 없습니다");
      if (switchedTrigger) await deps.secrets.delete(WEBHOOK_SECRET_KEY(id));
      await deps.audit.record({
        action: "automation.rule.update",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { name: def.name, trigger: def.trigger.type, enabled: def.enabled },
      });
      await applySchedule(row);
      return toRule(row);
    },

    setEnabled: async (id, enabled, m) => {
      const before = await ruleRow(id);
      if (enabled) defOf(before);
      const [row] = await db
        .update(schema.automationRules)
        .set({
          enabled,
          updatedAt: now(),
          ...(enabled ? { consecutiveFailures: 0, disabledReason: null } : {}),
        })
        .where(eq(schema.automationRules.id, id))
        .returning();
      if (row === undefined) throw new AppError(ErrorCode.NotFound, "규칙을 찾을 수 없습니다");
      await deps.audit.record({
        action: enabled ? "automation.rule.enable" : "automation.rule.disable",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
      });
      await applySchedule(row);
      return toRule(row);
    },

    deleteRule: async (id, m) => {
      const row = await ruleRow(id);
      // 대기열의 실행은 규칙이 지워지면 꺼낼 수 없으므로 건너뛴 것으로 남긴다
      await db
        .update(schema.automationRuns)
        .set({ status: "skipped", error: "규칙이 삭제되어 실행하지 않았습니다", finishedAt: now() })
        .where(
          and(
            eq(schema.automationRuns.ruleId, id),
            eq(schema.automationRuns.status, "queued"),
            isNull(schema.automationRuns.startedAt),
          ),
        );
      await db.delete(schema.automationRules).where(eq(schema.automationRules.id, id));
      await deps.secrets.delete(WEBHOOK_SECRET_KEY(id));
      await deps.jobs.unschedule(AUTOMATION_TICK_JOB, id).catch(() => undefined);
      await deps.audit.record({
        action: "automation.rule.delete",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { name: row.name },
      });
    },

    issueWebhookSecret: async (id, m) => {
      const row = await ruleRow(id);
      if (row.triggerType !== CORE_TRIGGERS.webhook)
        throw new AppError(ErrorCode.ValidationFailed, "웹훅 트리거 규칙이 아닙니다");
      if (!m.reauthed)
        throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
      const cfg = webhookConfigSchema.parse(row.triggerConfig);
      const secret = generateWebhookSecret();
      if (cfg.auth === "secret") {
        await db
          .update(schema.automationRules)
          .set({ webhookSecretHash: hashSecret(secret) })
          .where(eq(schema.automationRules.id, id));
        await deps.secrets.delete(WEBHOOK_SECRET_KEY(id));
      } else {
        await deps.secrets.set(WEBHOOK_SECRET_KEY(id), secret);
        await db
          .update(schema.automationRules)
          .set({ webhookSecretHash: null })
          .where(eq(schema.automationRules.id, id));
      }
      // 시크릿 값은 남기지 않는다
      await deps.audit.record({
        action: "automation.webhook.secret",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { auth: cfg.auth },
      });
      const origin = ((await deps.publicOrigin()) ?? "").replace(/\/$/, "");
      return { secret, url: `${origin}/api/hooks/${id}` };
    },

    runNow: async (id, m) => {
      const row = await ruleRow(id);
      if (row.triggerType === CORE_TRIGGERS.webhook)
        throw new AppError(
          ErrorCode.ValidationFailed,
          "웹훅 규칙은 URL로 실행합니다 (드라이런으로 미리 볼 수 있습니다)",
        );
      const trig = triggerOf(row.triggerType);
      if (trig === null) throw new AppError(ErrorCode.ValidationFailed, "알 수 없는 트리거입니다");
      const at = now();
      let event: AutomationEvent = {
        data: {
          manual: { at: at.toISOString() },
          schedule: { at: at.toISOString(), ...nowScope(at, await deps.timezone()) },
        },
        summary: "지금 실행",
      };
      if (trig.samples !== undefined) {
        const cfg = trig.config.parse(row.triggerConfig);
        const first = (await trig.samples(cfg, { limit: 1 }).catch(() => []))[0];
        if (first !== undefined)
          event = { ...first, summary: `지금 실행 (최근 이벤트: ${first.summary ?? ""})` };
        else if (trig.variables.length > 0 && trig.id !== CORE_TRIGGERS.schedule)
          throw new AppError(ErrorCode.Conflict, "실행에 쓸 최근 이벤트가 없습니다");
      }
      await deps.audit.record({
        action: "automation.run_now",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
      });
      return fire(row, event, { manual: true });
    },

    dryRun,

    listRuns: async (q) => {
      const conds = [
        ...(q.ruleId === undefined ? [] : [eq(schema.automationRuns.ruleId, q.ruleId)]),
        ...(q.status === undefined ? [] : [eq(schema.automationRuns.status, q.status)]),
      ];
      const rows = await db
        .select()
        .from(schema.automationRuns)
        .where(conds.length === 0 ? undefined : and(...conds))
        .orderBy(desc(schema.automationRuns.createdAt))
        .limit(q.limit);
      return rows.map(toSummary);
    },

    getRun: async (id) => {
      const r = await runRow(id);
      const a = approvalOf(r);
      return {
        ...toSummary(r),
        steps: parseSteps(r.steps),
        pendingStep: r.status === "waiting_approval" ? (a?.stepId ?? null) : null,
        requiresReauth: a?.requiresReauth ?? false,
        depth: r.depth,
      };
    },

    decide,

    stopRun: async (runId) => {
      const run = await runRow(runId);
      if (!ACTIVE.includes(statusOf(run.status))) return;
      await db
        .update(schema.automationRuns)
        .set({ status: "stopped" })
        .where(eq(schema.automationRuns.id, runId));
      controllers.get(runId)?.abort(new StepError("중지되었습니다"));
      if (run.agentRunId !== null) await deps.agent.stop(run.agentRunId).catch(() => undefined);
      const a = approvalOf(run);
      if (a?.notificationId != null)
        await deps.notifications.markRead(a.notificationId).catch(() => false);
      await finishRun(runId, "stopped", null);
    },

    emit,

    receiveWebhook: async (ruleId, req) => {
      const rule = await db.query.automationRules.findFirst({
        where: eq(schema.automationRules.id, ruleId),
      });
      if (rule === undefined || rule.triggerType !== CORE_TRIGGERS.webhook)
        return { ok: false, accepted: false };
      const cfg = webhookConfigSchema.safeParse(rule.triggerConfig);
      if (!cfg.success) return { ok: false, accepted: false };
      const h = req.headers;
      let ok: boolean;
      if (cfg.data.auth === "secret")
        ok = secretMatches(
          presentedSecret({
            secret: h["x-desk-webhook-secret"],
            authorization: h["authorization"],
          }),
          rule.webhookSecretHash,
        );
      else
        ok =
          verifySignature({
            secret: await deps.secrets.get(WEBHOOK_SECRET_KEY(rule.id)),
            body: req.body,
            timestamp: h["x-desk-timestamp"] ?? null,
            signature: h["x-desk-signature"] ?? null,
            githubSignature: h["x-hub-signature-256"] ?? null,
            nowSec: Math.floor(now().getTime() / 1000),
          }) === "ok";
      if (!ok) return { ok: false, accepted: false };
      const contentType = (h["content-type"] ?? "").slice(0, 100);
      let body: unknown = req.body.slice(0, 20_000);
      if (/json/i.test(contentType)) {
        try {
          body = JSON.parse(req.body);
        } catch {
          body = req.body.slice(0, 20_000);
        }
      }
      const r = await fire(rule, {
        data: { webhook: { body, contentType, receivedAt: now().toISOString() } },
        summary: `웹훅 (${req.body.length}바이트)`,
      });
      return { ok: true, accepted: r.runId !== null };
    },

    noteWrite: (path) => {
      const o = automationContext.getStore();
      if (o !== undefined) recent.note(path, o);
    },

    execute: async (runId) => {
      await execute(runId);
    },

    tick: async (ruleId) => {
      const rule = await db.query.automationRules.findFirst({
        where: eq(schema.automationRules.id, ruleId),
      });
      if (rule === undefined || rule.triggerType !== CORE_TRIGGERS.schedule) {
        await deps.jobs.unschedule(AUTOMATION_TICK_JOB, ruleId).catch(() => undefined);
        return;
      }
      const at = now();
      const s = await scheduleInfo(rule.triggerConfig).catch(() => null);
      await fire(rule, {
        data: {
          schedule: { at: at.toISOString(), ...nowScope(at, s?.tz ?? (await deps.timezone())) },
        },
        summary: s === null ? "예약 실행" : `예약 실행 · ${describeSchedule(s.config, s.tz)}`,
      });
    },

    expire: async () => {
      const rows = await db
        .select()
        .from(schema.automationRuns)
        .where(
          and(
            eq(schema.automationRuns.status, "waiting_approval"),
            isNotNull(schema.automationRuns.approvalExpiresAt),
            lt(schema.automationRuns.approvalExpiresAt, now()),
          ),
        );
      for (const r of rows) await expireRun(r);
      // 대기열이 멈춘 규칙(재시작 등으로 startNext를 놓친 경우)을 다시 꺼낸다
      const stuck = await db
        .selectDistinct({ ruleId: schema.automationRuns.ruleId })
        .from(schema.automationRuns)
        .where(
          and(
            eq(schema.automationRuns.status, "queued"),
            isNotNull(schema.automationRuns.ruleId),
            lt(schema.automationRuns.createdAt, new Date(now().getTime() - 60_000)),
          ),
        );
      for (const s of stuck)
        if (s.ruleId !== null)
          await startNext(s.ruleId).catch((err: unknown) =>
            logger.warn(
              { ruleId: s.ruleId, err: errorText(err) },
              "automation backlog sweep failed",
            ),
          );
      return rows.length;
    },

    syncSchedules: async () => {
      const rows = await db
        .select()
        .from(schema.automationRules)
        .where(eq(schema.automationRules.triggerType, CORE_TRIGGERS.schedule));
      const wanted = new Set(rows.filter((r) => r.enabled).map((r) => r.id));
      for (const key of await deps.jobs
        .scheduleKeys(AUTOMATION_TICK_JOB)
        .catch(() => [] as string[]))
        if (!wanted.has(key))
          await deps.jobs.unschedule(AUTOMATION_TICK_JOB, key).catch(() => undefined);
      for (const r of rows) await applySchedule(r);
    },

    flushDebounce: async () => {
      const items = [...debouncers.values()];
      debouncers.clear();
      for (const d of items) {
        clearTimeout(d.timer);
        await d.fire();
      }
    },
  };
  return service;
}
