import { and, asc, desc, eq, inArray, schema, sql, type Database } from "@desk/db";
import {
  generateText,
  isStepCount,
  jsonSchema,
  modelMessageSchema,
  streamText,
  tool,
  type ModelMessage,
  type ToolApprovalResponse,
  type ToolSet,
} from "@desk/llm";
import type { AgentToolRisk, ToolPreview } from "@desk/module-sdk";
import {
  AppError,
  ErrorCode,
  type AgentApproval,
  type AgentEvent,
  type AgentRunDetail,
  type AgentRunStatus,
  type AgentRunSummary,
  type AgentStreamEvent,
} from "@desk/shared";
import { z } from "zod";
import type { AuditService } from "../core/audit.ts";
import type { SettingsService } from "../core/settings.ts";
import type { JobRunner } from "../jobs/queue.ts";
import type { LlmService } from "../llm/service.ts";
import type { Logger } from "../logger.ts";
import type { NotificationBus } from "../notifications/bus.ts";
import type { NotificationService } from "../notifications/service.ts";
import { automationContext, type AutomationOrigin } from "../automation/context.ts";
import {
  AUTO_APPROVE_WINDOW_MS,
  canAutoApprove,
  gateFor,
  maxRisk,
  previewHash,
  windowApproves,
  type ApprovalGate,
} from "./policy.ts";
import {
  compactBoundary,
  estimateTokens,
  parseCompaction,
  SUMMARY_SYSTEM,
  summaryBlock,
  summaryInput,
  summaryPrompt,
  userEventIndex,
  viewOf,
  type Compaction,
} from "./compaction.ts";
import { buildInstructions, buildTurnContext, TURN_CONTEXT_TAG } from "./prompt.ts";
import type { AgentToolEntry } from "./tools.ts";
import { toText, truncate, wrapUntrusted } from "./untrusted.ts";

// 에이전트 실행 (SPEC 7.10, T6.15~T6.28, ADR 035).
// 한 run은 대화 하나다. 루프는 작업 큐(`agent.run`)에서 돌아 브라우저를 닫아도 이어진다.
// 승인은 AI SDK 내장 toolApproval('user-approval')로 멈추고, 사용자가 결정하면 tool-approval-response를 붙여 다시 돈다.
// 승인된 도구도 execute 직전에 DB의 승인 상태와 승인 카드 해시를 다시 확인한다 (심층 방어).

export const AGENT_RUN_JOB = "agent.run";
export const AGENT_MODULE_ID = "agent";

export interface AgentSettings {
  maxSteps: number;
  maxDurationSec: number;
  maxTokensPerRun: number;
  maxMcpCallsPerRun: number;
  skillsOff: string[];
  skillsOn: string[];
  memoryEnabled: boolean;
  memoryAutoRetain: boolean;
  memoryRetainToolResults: boolean;
  memoryExcludeModules: string[];
  memoryRecallTokens: number;
  webSearchBackend: "off" | "searxng" | "exa";
  agentProfile: string;
  reasoning: AgentReasoning;
  compactAtTokens: number;
}

export const AGENT_REASONING = [
  "provider-default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type AgentReasoning = (typeof AGENT_REASONING)[number];

export const agentSettingsSchema = z.object({
  maxSteps: z.number().default(20),
  maxDurationSec: z.number().default(600),
  maxTokensPerRun: z.number().default(300_000),
  maxMcpCallsPerRun: z.number().default(30),
  skillsOff: z.array(z.string()).default([]),
  skillsOn: z.array(z.string()).default([]),
  memoryEnabled: z.boolean().default(true),
  memoryAutoRetain: z.boolean().default(true),
  memoryRetainToolResults: z.boolean().default(false),
  memoryExcludeModules: z.array(z.string()).default([]),
  memoryRecallTokens: z.number().default(2000),
  webSearchBackend: z.enum(["off", "searxng", "exa"]).default("off"),
  agentProfile: z.string().max(2000).default(""),
  reasoning: z.enum(AGENT_REASONING).default("provider-default"),
  compactAtTokens: z.number().default(60_000),
});

/** run 시작 시 고정하는 스킬 목록 항목 */
export interface RunSkill {
  name: string;
  description: string;
}

/** 실행 문맥 (도구 공급자가 받는다) */
export interface RunContext {
  runId: string;
  settings: AgentSettings;
  /** run 시작 시 고정한 스킬 목록 */
  skills: RunSkill[];
  isTainted: () => boolean;
  markTainted: (why: string) => void;
}

/** 코어 도구(search, 스킬, 메모리, MCP)를 run마다 만든다 */
export type ToolProvider = (ctx: RunContext) => Promise<AgentToolEntry[]>;

export interface MemoryHooks {
  /** run의 첫 turn에서 부른다. 시스템 프롬프트 뒤에 붙일 <memory> 블록과 오염 여부 */
  recall: (
    query: string,
    settings: AgentSettings,
  ) => Promise<{ block: string; count: number; tainted: boolean } | null>;
  /** turn이 끝난 뒤 (자동 저장) */
  retain: (runId: string) => Promise<void>;
}

export interface AgentServiceDeps {
  db: Database;
  llm: LlmService;
  jobs: JobRunner;
  bus: NotificationBus;
  notifications: NotificationService;
  audit: AuditService;
  settings: SettingsService;
  logger: Logger;
  /** 모듈 도구 + 코어 도구 */
  tools: ToolProvider;
  /** 켜진 스킬 목록 (run 시작 시 고정) */
  skills: (settings: AgentSettings) => Promise<RunSkill[]>;
  /** `/skill-name` 지정 → 미리 넣을 스킬 본문 */
  preloadSkills: (
    text: string,
    skills: RunSkill[],
  ) => Promise<{ rest: string; loaded: Array<{ name: string; body: string }> }>;
  memory: MemoryHooks | null;
  timezone: () => Promise<string>;
}

/** 자동화가 시작하는 run (ADR 050) */
export interface AutomationRunOptions {
  text: string;
  title: string;
  origin: { kind: "automation"; ruleId: string | null; runId: string; depth: number };
  /** 쓸 수 있는 도구 이름. 빈 배열이면 read 도구만 */
  toolScope: string[];
  /** 승인 없이 실행할 write 도구 (규칙 허용 목록) */
  autoAllow: string[];
  /** 외부 콘텐츠로 시작했는가 */
  tainted: boolean;
}

export interface AgentRunOutcome {
  status: "completed" | "failed" | "stopped";
  /** 마지막 답변 */
  text: string;
  error: string | null;
}

/** 도구 범위 적용 (자동화 run). 범위가 없으면 그대로, 빈 배열이면 read 도구만 */
export function scopeTools(entries: AgentToolEntry[], scope: string[] | null): AgentToolEntry[] {
  if (scope === null) return entries;
  if (scope.length === 0) return entries.filter((e) => e.risk === "read" && e.baseRisk === "read");
  const allow = new Set(scope);
  return entries.filter((e) => allow.has(e.name));
}

type RunRow = typeof schema.agentRuns.$inferSelect;
type ApprovalRow = typeof schema.agentApprovals.$inferSelect;

const now = () => new Date().toISOString();

function statusOf(s: string): AgentRunStatus {
  const r = z
    .enum(["queued", "running", "waiting_approval", "completed", "failed", "stopped"])
    .safeParse(s);
  return r.success ? r.data : "failed";
}

function parseMessages(raw: unknown[]): ModelMessage[] {
  return z.array(modelMessageSchema).parse(raw);
}

/** 마지막 사용자 메시지 앞에 턴 맥락을 붙인다 (이미 붙어 있으면 그대로) */
export function withTurnContext(messages: ModelMessage[], context: string): ModelMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "user") return messages;
  const parts =
    typeof last.content === "string"
      ? [{ type: "text" as const, text: last.content }]
      : last.content;
  const first = parts[0];
  if (first?.type === "text" && first.text.startsWith(`<${TURN_CONTEXT_TAG}>`)) return messages;
  return [
    ...messages.slice(0, -1),
    { ...last, content: [{ type: "text", text: context }, ...parts] },
  ];
}

/** 메시지의 글 부분만 (턴 맥락 블록은 뺀다) */
function plainText(m: ModelMessage): string {
  const parts =
    typeof m.content === "string"
      ? [m.content]
      : m.content.flatMap((p) => (p.type === "text" ? [p.text] : []));
  return parts
    .filter((t) => !t.startsWith(`<${TURN_CONTEXT_TAG}>`))
    .join("\n")
    .trim();
}

/**
 * 메모리 recall 검색어 (T15.16). 마지막 사용자 발화가 짧으면("응 그걸로 해줘") 그것만으로는 엉뚱한 기억이 나오므로
 * 바로 앞 답변 일부를 함께 넣는다.
 */
export function recallQuery(messages: ModelMessage[]): string {
  const lastUserIdx = messages.findLastIndex((m) => m.role === "user");
  const lastUser = messages[lastUserIdx];
  if (lastUser === undefined) return "";
  const q = plainText(lastUser);
  if (q.length >= 30) return q.slice(0, 2000);
  const prev = messages
    .slice(0, lastUserIdx)
    .findLast((m) => m.role === "assistant" && plainText(m) !== "");
  if (prev === undefined) return q;
  return `${q}\n(앞 답변: ${plainText(prev).slice(0, 500)})`;
}

export const WRAP_UP_INSTRUCTIONS = `<${TURN_CONTEXT_TAG}>
## 마지막 단계 (시스템 알림)
이번 요청에서 쓸 수 있는 단계나 토큰 예산이 다 됐다. 도구는 더 쓸 수 없다. 도구 호출 형식의 글도 쓰지 말고, 사용자에게 보여 줄 답만 쓴다.
다음을 짧게 정리해 답한다.
- 지금까지 한 일 (결과 링크 포함)
- 아직 못 한 일
- 이어서 하려면 사용자가 무엇을 하면 되는지 (예: "계속해 줘"라고 말하기)
</${TURN_CONTEXT_TAG}>`;

/** 이 스텝에서 도구를 끄고 마무리해야 하는가 (T15.6). 스텝이 하나뿐이면 도구를 쓸 수 있게 둔다 */
export function wrapUpNeeded(o: {
  stepNumber: number;
  remaining: number;
  tokens: number;
  maxTokens: number;
}): boolean {
  if (o.remaining > 1 && o.stepNumber >= o.remaining - 1) return true;
  return o.stepNumber > 0 && o.tokens >= o.maxTokens * 0.9;
}

function summarize(value: unknown, max = 300): string {
  const t = toText(value).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

const anyRecord = z.record(z.string(), z.unknown());

/** MCP 도구의 입력 JSON Schema (객체가 아니면 빈 객체 스키마) */
function jsonSchemaOf(v: unknown): Parameters<typeof jsonSchema>[0] {
  const r = anyRecord.safeParse(v);
  return r.success ? r.data : { type: "object" };
}
export function recordOf(v: unknown): Record<string, unknown> {
  const r = anyRecord.safeParse(v);
  return r.success ? r.data : {};
}

function linksOf(value: unknown): Array<{ label: string; uri: string }> {
  const out: Array<{ label: string; uri: string }> = [];
  const visit = (v: unknown, depth: number) => {
    if (out.length >= 10 || depth > 4 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    const o = recordOf(v);
    const link = o["link"] ?? o["uri"];
    if (typeof link === "string" && link.startsWith("/app/")) {
      const label = [o["title"], o["subject"], o["path"], o["name"]].find(
        (x): x is string => typeof x === "string" && x !== "",
      );
      out.push({ label: (label ?? link).slice(0, 120), uri: link });
    }
    for (const x of Object.values(o)) visit(x, depth + 1);
  };
  visit(value, 0);
  return out;
}

/** 결과(또는 그 안의 목록 항목)가 AI 금지 표시(`aiBlocked`)를 담고 있는가 */
export function isAiBlocked(out: unknown): boolean {
  if (Array.isArray(out)) return out.some((x) => isAiBlocked(x));
  if (typeof out !== "object" || out === null) return false;
  if ("aiBlocked" in out && out.aiBlocked === true) return true;
  if ("aiBlockedCount" in out && typeof out.aiBlockedCount === "number" && out.aiBlockedCount > 0)
    return true;
  if ("items" in out && Array.isArray(out.items))
    return out.items.some(
      (x: unknown) =>
        typeof x === "object" && x !== null && "aiBlocked" in x && x.aiBlocked === true,
    );
  return false;
}

function errorText(err: unknown): string {
  if (err instanceof AppError) return err.message;
  if (err instanceof Error) {
    const status =
      "statusCode" in err && typeof err.statusCode === "number" ? err.statusCode : null;
    if (status === 401 || status === 403) return `LLM 인증 실패 (${status})`;
    if (status === 429) return "LLM 요청 한도 초과 (429)";
    if (status !== null) return `LLM 오류 (${status})`;
    return err.message.slice(0, 300);
  }
  return "알 수 없는 오류";
}

export interface AgentService {
  /**
   * 새 대화. `tainted`면 외부 콘텐츠(공유 받은 내용 등, T13.11)로 시작한 run이라 위험도를 낮춘 MCP 도구도 승인을 받는다.
   * `title`이 없으면 첫 메시지 앞부분을 쓴다.
   */
  start: (text: string, opts?: { tainted?: boolean; title?: string }) => Promise<{ runId: string }>;
  /** 자동화 단계의 에이전트 실행 (도구 범위, 허용 목록, 오염 표시) */
  startAutomation: (opts: AutomationRunOptions) => Promise<{ runId: string }>;
  /** run이 끝날 때 부를 함수 (자동화가 다음 단계로 넘어간다) */
  onFinished: (fn: (runId: string, outcome: AgentRunOutcome) => Promise<void>) => void;
  send: (runId: string, text: string) => Promise<void>;
  stop: (runId: string) => Promise<void>;
  resume: (runId: string) => Promise<void>;
  remove: (runId: string) => Promise<void>;
  list: (limit: number) => Promise<AgentRunSummary[]>;
  get: (runId: string) => Promise<AgentRunDetail>;
  pendingApprovals: () => Promise<AgentApproval[]>;
  decide: (
    approvalId: string,
    decision: {
      approved: boolean;
      via: "app" | "notification";
      reauthed: boolean;
      userInput?: Record<string, string>;
      /** 이 대화에서 같은 도구를 다시 묻지 않는다 (오염된 대화의 read MCP 도구만, ADR 058) */
      remember?: boolean;
    },
  ) => Promise<void>;
  /**
   * 이 대화의 모든 승인 요청을 10분 동안 자동 승인한다 (ADR 063). 켤 때는 본인 확인이 필요하고,
   * 대기 중인 승인 요청도 함께 승인한다. 자동화가 시작한 run에는 쓸 수 없다
   */
  setAutoApprove: (
    runId: string,
    d: { enabled: boolean; reauthed: boolean },
  ) => Promise<{ until: string | null }>;
  /** 작업 큐 핸들러 */
  execute: (runId: string) => Promise<void>;
  /** 기동 시 중단된 run 정리 */
  recover: () => Promise<void>;
  toolCatalog: () => Promise<
    Array<{ name: string; description: string; risk: string; source: string; untrusted: boolean }>
  >;
  settings: () => Promise<AgentSettings>;
}

function toApproval(a: ApprovalRow, fields: AgentToolEntry["userFields"]): AgentApproval {
  const st = z
    .enum(["pending", "approved", "rejected", "expired", "executed", "failed"])
    .safeParse(a.status);
  return {
    id: a.id,
    runId: a.runId,
    toolName: a.toolName,
    risk: a.risk,
    status: st.success ? st.data : "failed",
    requiresReauth: a.requiresReauth,
    autoApprovable: canAutoApprove(a),
    preview: a.preview,
    input: a.input,
    userFields: fields ?? [],
    createdAt: a.createdAt.toISOString(),
    decidedAt: a.decidedAt?.toISOString() ?? null,
  };
}

function summary(r: RunRow, pending: number): AgentRunSummary {
  return {
    id: r.id,
    title: r.title,
    status: statusOf(r.status),
    tainted: r.tainted,
    steps: r.steps,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    pendingApprovals: pending,
  };
}

function automationOriginOf(run: RunRow): AutomationOrigin | null {
  const p = z
    .object({ ruleId: z.string().nullable(), runId: z.string(), depth: z.number().default(0) })
    .safeParse(run.origin);
  return p.success ? p.data : null;
}

/** 자동화 run의 허용 목록 (write 도구만 승인 없이, ADR 050) */
function autoAllowOf(run: RunRow): Set<string> {
  return new Set(run.origin === null ? [] : run.autoAllow);
}

const approvalEvent = z.object({
  type: z.literal("approval"),
  approvalId: z.string(),
  toolName: z.string(),
});
const rememberEvent = z.object({
  type: z.literal("decision"),
  approvalId: z.string(),
  approved: z.literal(true),
  remember: z.literal(true),
});

/** 이 대화에서 사용자가 "자동 승인"을 고른 도구 (ADR 058). run 이벤트에서 다시 만든다 */
export function runAllowedOf(events: unknown[]): Set<string> {
  const toolOf = new Map<string, string>();
  const out = new Set<string>();
  for (const e of events) {
    const a = approvalEvent.safeParse(e);
    if (a.success) {
      toolOf.set(a.data.approvalId, a.data.toolName);
      continue;
    }
    const d = rememberEvent.safeParse(e);
    const name = d.success ? toolOf.get(d.data.approvalId) : undefined;
    if (name !== undefined) out.add(name);
  }
  return out;
}

export function createAgentService(deps: AgentServiceDeps): AgentService {
  const { db, logger } = deps;
  const controllers = new Map<string, AbortController>();
  const finishHooks: Array<(runId: string, outcome: AgentRunOutcome) => Promise<void>> = [];
  /** 승인 카드에서 받은 사용자 입력 (저장하지 않는다). approvalId → 값 */
  const userInputs = new Map<string, Record<string, string>>();

  const settings = async (): Promise<AgentSettings> =>
    agentSettingsSchema.parse(await deps.settings.getValues(AGENT_MODULE_ID));

  const publish = (e: AgentStreamEvent) => {
    deps.bus.broadcast({
      event: "module",
      data: { moduleId: AGENT_MODULE_ID, type: "stream", data: e },
    });
  };

  const runRow = async (id: string): Promise<RunRow> => {
    const r = await db.query.agentRuns.findFirst({ where: eq(schema.agentRuns.id, id) });
    if (r === undefined) throw new AppError(ErrorCode.NotFound, "대화를 찾을 수 없습니다");
    return r;
  };

  const pushEvents = async (runId: string, events: AgentEvent[]) => {
    if (events.length === 0) return;
    await db
      .update(schema.agentRuns)
      .set({
        events: sql`${schema.agentRuns.events} || ${JSON.stringify(events)}::jsonb`,
        updatedAt: sql`now()`,
      })
      .where(eq(schema.agentRuns.id, runId));
    for (const event of events) publish({ kind: "event", runId, event });
  };

  /**
   * ② 대화 앞부분 요약 (ADR 065) 🔒. 보기가 기준을 넘고 새로 요약할 범위가 있으면 summary 용도 모델로 요약해 저장한다.
   * 승인 대기 중인 호출이 있으면 하지 않는다. 실패하면 이전 상태로 그냥 진행한다
   */
  const maybeCompact = async (
    run: RunRow,
    messages: ModelMessage[],
    s: AgentSettings,
    tainted: boolean,
  ): Promise<Compaction | null> => {
    const prev = parseCompaction(run.compaction);
    if (s.compactAtTokens <= 0) return prev;
    if (estimateTokens(viewOf(messages, prev)) <= s.compactAtTokens) return prev;
    const b = compactBoundary(messages, prev?.upTo ?? 0);
    if (b === null) return prev;
    const pending = await db
      .select({ id: schema.agentApprovals.id })
      .from(schema.agentApprovals)
      .where(
        and(eq(schema.agentApprovals.runId, run.id), eq(schema.agentApprovals.status, "pending")),
      )
      .limit(1);
    if (pending.length > 0) return prev;
    const events = (await runRow(run.id)).events;
    const to = userEventIndex(events, b.userOrdinal);
    try {
      const { model } = await deps.llm.getModel("summary", { runId: run.id });
      const r = await generateText({
        model,
        instructions: SUMMARY_SYSTEM,
        prompt: summaryPrompt(
          prev?.summary ?? null,
          summaryInput(events, prev?.eventIndex ?? 0, to),
        ),
        maxOutputTokens: 2048,
        maxRetries: 1,
      });
      const next: Compaction = {
        upTo: b.upTo,
        summary: r.text.trim().slice(0, 6000),
        tainted: tainted || prev?.tainted === true,
        eventIndex: to,
        at: now(),
      };
      if (next.summary === "") return prev;
      await db
        .update(schema.agentRuns)
        .set({ compaction: next })
        .where(eq(schema.agentRuns.id, run.id));
      await pushEvents(run.id, [
        { type: "compacted", at: now(), count: b.userOrdinal, summary: next.summary },
      ]);
      return next;
    } catch (err) {
      logger.warn({ runId: run.id, err: errorText(err) }, "agent compaction failed");
      return prev;
    }
  };

  const setStatus = async (
    runId: string,
    status: AgentRunStatus,
    extra: Partial<typeof schema.agentRuns.$inferInsert> = {},
  ) => {
    await db
      .update(schema.agentRuns)
      .set({ status, ...extra, updatedAt: sql`now()` })
      .where(eq(schema.agentRuns.id, runId));
    publish({ kind: "status", runId, status });
  };

  let toolFieldsCache = new Map<string, AgentToolEntry["userFields"]>();

  const enqueue = async (runId: string) => {
    await deps.jobs.enqueue(AGENT_RUN_JOB, { runId }, { singletonKey: `agent.run:${runId}` });
  };

  const addUserMessage = async (run: RunRow, text: string) => {
    const skillList = z
      .array(z.object({ name: z.string(), description: z.string() }))
      .parse(run.skills);
    const { rest, loaded } = await deps.preloadSkills(text, skillList);
    const content =
      loaded.length === 0
        ? rest
        : `${loaded.map((s) => `<skill name="${s.name}">\n${s.body}\n</skill>`).join("\n\n")}\n\n${rest}`;
    const messages = [...run.messages, { role: "user", content }];
    await db
      .update(schema.agentRuns)
      .set({ messages, status: "queued", steps: 0, error: null, updatedAt: sql`now()` })
      .where(eq(schema.agentRuns.id, run.id));
    await pushEvents(run.id, [
      {
        type: "user",
        at: now(),
        text,
        ...(loaded.length === 0 ? {} : { skills: loaded.map((s) => s.name) }),
      },
    ]);
    publish({ kind: "status", runId: run.id, status: "queued" });
  };

  /** 승인 요청을 저장하고 알린다. 미리보기를 만들 수 없으면(예: etag 충돌) 바로 거부 응답을 돌려준다 */
  const createApproval = async (
    run: RunRow,
    req: { approvalId: string; toolCallId: string; toolName: string; input: unknown },
    entry: AgentToolEntry | undefined,
    risk: AgentToolRisk,
    gate: ApprovalGate,
  ): Promise<ToolApprovalResponse | null> => {
    if (entry === undefined)
      return {
        type: "tool-approval-response",
        approvalId: req.approvalId,
        approved: false,
        reason: "알 수 없는 도구",
      };
    let preview: ToolPreview;
    try {
      preview =
        entry.preview === undefined
          ? {
              title: `${entry.name} 실행`,
              summary: entry.description,
              diff: truncate(toText(req.input), 20_000),
            }
          : await entry.preview(req.input, { signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      const reason = `미리보기를 만들지 못했습니다: ${errorText(err)}`;
      await pushEvents(run.id, [
        {
          type: "tool-result",
          at: now(),
          id: req.toolCallId,
          name: req.toolName,
          ok: false,
          summary: reason,
        },
      ]);
      return {
        type: "tool-approval-response",
        approvalId: req.approvalId,
        approved: false,
        reason,
      };
    }
    const [row] = await db
      .insert(schema.agentApprovals)
      .values({
        runId: run.id,
        toolCallId: req.toolCallId,
        sdkApprovalId: req.approvalId,
        toolName: req.toolName,
        risk,
        input: req.input,
        preview,
        previewHash: previewHash(req.toolName, req.input, preview),
        requiresReauth: gate === "approve_reauth",
      })
      .onConflictDoNothing()
      .returning();
    if (row === undefined) return null;
    await pushEvents(run.id, [
      { type: "approval", at: now(), approvalId: row.id, toolName: req.toolName },
    ]);
    const res = await deps.notifications
      .notify({
        category: "agent.approval",
        title: `승인 요청: ${preview.title}`,
        body:
          gate === "approve_reauth"
            ? `${run.title} · 본인 확인이 필요해 앱에서 승인해야 합니다`
            : `${run.title} · ${preview.summary ?? entry.name}`.slice(0, 300),
        link: `/app/agent?run=${run.id}`,
        severity: risk === "write" ? "info" : "warning",
        tag: `agent.approval.${row.id}`,
        actions:
          gate === "approve_reauth"
            ? [{ id: "reject", title: "거부" }]
            : [
                { id: "approve", title: "승인" },
                { id: "reject", title: "거부" },
              ],
      })
      .catch(() => null);
    if (res !== null && "id" in res)
      await db
        .update(schema.agentApprovals)
        .set({ notificationId: res.id })
        .where(eq(schema.agentApprovals.id, row.id));
    return null;
  };

  /** 도구 엔트리 → AI SDK 도구 (execute는 승인 재확인 + 감사 로그 + untrusted 래핑) */
  const buildToolSet = (
    run: RunRow,
    entries: AgentToolEntry[],
    state: {
      tainted: boolean;
      runAllowed: Set<string>;
      /** 10분 자동 승인 창이 승인을 대신한 호출 (toolApproval에서 정한다) */
      windowCalls: Set<string>;
      mcpCalls: number;
      maxMcp: number;
    },
  ) => {
    const set: ToolSet = {};
    const allowed = autoAllowOf(run);
    const actor = run.origin === null ? "agent" : "automation";
    for (const e of entries) {
      const inputSchema =
        "jsonSchema" in e.inputSchema
          ? jsonSchema(jsonSchemaOf(e.inputSchema.jsonSchema))
          : e.inputSchema;
      set[e.name] = tool({
        description: e.description,
        inputSchema,
        execute: async (
          input: unknown,
          opts: { toolCallId: string; abortSignal?: AbortSignal },
        ) => {
          const signal = opts.abortSignal ?? AbortSignal.timeout(120_000);
          let userInput: Record<string, string> | undefined;
          let approvalRow: ApprovalRow | undefined;
          const risk = maxRisk(e.risk, (await e.riskFor?.(input)) ?? "read");
          const gate = gateFor({
            risk,
            baseRisk: e.baseRisk,
            tainted: state.tainted,
            autoAllowed: allowed.has(e.name),
            runAllowed: state.runAllowed.has(e.name),
          });
          if (gate !== "auto")
            approvalRow = await db.query.agentApprovals.findFirst({
              where: and(
                eq(schema.agentApprovals.runId, run.id),
                eq(schema.agentApprovals.toolCallId, opts.toolCallId),
              ),
            });
          // 승인 요청이 있는 호출(이어서 실행되는 승인된 호출 포함)은 언제나 승인 행으로 확인한다
          const viaWindow =
            gate !== "auto" && approvalRow === undefined && state.windowCalls.has(opts.toolCallId);
          if (gate !== "auto" && !viaWindow) {
            let refusal: string | null = null;
            if (approvalRow?.status !== "approved") refusal = "승인되지 않은 도구 호출입니다";
            else if (gate === "approve_reauth" && !approvalRow.requiresReauth)
              refusal = "승인 등급이 맞지 않습니다. 다시 요청하세요";
            else {
              const fresh = await (
                e.preview === undefined
                  ? Promise.resolve({
                      title: `${e.name} 실행`,
                      summary: e.description,
                      diff: truncate(toText(input), 20_000),
                    })
                  : e.preview(input, { signal })
              ).catch((err: unknown) => ({ title: `미리보기 실패: ${errorText(err)}` }));
              if (previewHash(e.name, input, fresh) !== approvalRow.previewHash)
                refusal = "승인한 뒤 내용이 바뀌어 실행하지 않았습니다. 다시 승인을 요청하세요";
            }
            if (refusal !== null) {
              if (approvalRow !== undefined)
                await db
                  .update(schema.agentApprovals)
                  .set({ status: "failed" })
                  .where(eq(schema.agentApprovals.id, approvalRow.id));
              await deps.audit.record({
                action: "agent.tool",
                target: e.name,
                success: false,
                meta: { runId: run.id, risk, toolCallId: opts.toolCallId, refused: refusal },
              });
              await pushEvents(run.id, [
                {
                  type: "tool-result",
                  at: now(),
                  id: opts.toolCallId,
                  name: e.name,
                  ok: false,
                  summary: refusal,
                },
              ]);
              throw new Error(refusal);
            }
            if (approvalRow !== undefined) {
              userInput = userInputs.get(approvalRow.id);
              userInputs.delete(approvalRow.id);
            }
          } else if (gate === "auto" && state.runAllowed.has(e.name)) {
            // "자동 승인"을 고른 바로 그 호출: 승인 카드가 "실행됨"으로 바뀌게 승인 행을 찾아 둔다
            approvalRow = await db.query.agentApprovals.findFirst({
              where: and(
                eq(schema.agentApprovals.runId, run.id),
                eq(schema.agentApprovals.toolCallId, opts.toolCallId),
                eq(schema.agentApprovals.status, "approved"),
              ),
            });
          }
          if (e.mcp === true) {
            state.mcpCalls++;
            if (state.mcpCalls > state.maxMcp)
              throw new Error("이 대화의 MCP 도구 호출 한도를 넘었습니다");
          }
          await pushEvents(run.id, [
            {
              type: "tool-call",
              at: now(),
              id: opts.toolCallId,
              name: e.name,
              input,
              risk,
              ...(viaWindow ? { autoApproved: true } : {}),
            },
          ]);
          try {
            const call = () =>
              e.execute(input, {
                signal,
                runId: run.id,
                actor,
                ...(userInput === undefined ? {} : { userInput }),
              });
            // 자동화가 시작한 run: 도구가 일으킨 트리거 이벤트에 출처를 붙인다 (자기 트리거 방지, ADR 050)
            const origin = automationOriginOf(run);
            const out = await (origin === null ? call() : automationContext.run(origin, call));
            if (approvalRow !== undefined)
              await db
                .update(schema.agentApprovals)
                .set({ status: "executed" })
                .where(eq(schema.agentApprovals.id, approvalRow.id));
            await deps.audit.record({
              action: "agent.tool",
              target: e.name,
              meta: {
                runId: run.id,
                risk,
                toolCallId: opts.toolCallId,
                source: e.source,
                ...(run.origin === null ? {} : { origin: run.origin }),
                ...(viaWindow
                  ? { autoApproveWindow: true }
                  : gate === "auto" && risk !== "read"
                    ? { autoAllowed: true }
                    : {}),
              },
            });
            await pushEvents(run.id, [
              {
                type: "tool-result",
                at: now(),
                id: opts.toolCallId,
                name: e.name,
                ok: true,
                summary: summarize(out),
                ...(e.untrusted ? { untrusted: true } : {}),
                // AI 금지 항목을 만났다: 메모리 자동 저장이 이 호출의 입력을 남기지 않는다 (T10.18)
                ...(isAiBlocked(out) ? { aiBlocked: true } : {}),
                links: linksOf(out),
              },
            ]);
            if (e.untrusted) {
              if (!state.tainted) {
                state.tainted = true;
                await db
                  .update(schema.agentRuns)
                  .set({ tainted: true })
                  .where(eq(schema.agentRuns.id, run.id));
              }
              return wrapUntrusted(`tool:${e.name}`, out);
            }
            return truncate(toText(out));
          } catch (err) {
            if (approvalRow !== undefined)
              await db
                .update(schema.agentApprovals)
                .set({ status: "failed" })
                .where(eq(schema.agentApprovals.id, approvalRow.id));
            const msg = errorText(err);
            await deps.audit.record({
              action: "agent.tool",
              target: e.name,
              success: false,
              meta: {
                runId: run.id,
                risk,
                toolCallId: opts.toolCallId,
                source: e.source,
                error: msg,
              },
            });
            await pushEvents(run.id, [
              {
                type: "tool-result",
                at: now(),
                id: opts.toolCallId,
                name: e.name,
                ok: false,
                summary: msg,
              },
            ]);
            throw new Error(msg, { cause: err });
          }
        },
      });
    }
    return set;
  };

  const finish = async (
    run: RunRow,
    status: "completed" | "failed" | "stopped",
    error: string | null,
  ) => {
    await setStatus(run.id, status, { error, turnStartedAt: null });
    await pushEvents(run.id, [
      { type: "status", at: now(), status, ...(error === null ? {} : { note: error }) },
    ]);
    if (status !== "stopped")
      await deps.notifications
        .notify({
          category: "agent.completed",
          title:
            status === "completed" ? `에이전트 완료: ${run.title}` : `에이전트 실패: ${run.title}`,
          ...(error === null ? {} : { body: error }),
          link: `/app/agent?run=${run.id}`,
          severity: status === "completed" ? "success" : "error",
          tag: `agent.completed.${run.id}`,
        })
        .catch(() => undefined);
    if (status === "completed" && deps.memory !== null) {
      await deps.memory
        .retain(run.id)
        .catch((err: unknown) => logger.warn({ err: errorText(err) }, "memory retain failed"));
    }
    if (run.origin !== null && finishHooks.length > 0) {
      const fresh = await runRow(run.id).catch(() => run);
      const last = fresh.events
        .toReversed()
        .map((e) => z.object({ type: z.literal("assistant"), text: z.string() }).safeParse(e))
        .find((p) => p.success);
      const outcome: AgentRunOutcome = { status, text: last?.data?.text ?? "", error };
      for (const fn of finishHooks)
        await fn(run.id, outcome).catch((err: unknown) =>
          logger.warn({ err: errorText(err) }, "agent finish hook failed"),
        );
    }
  };

  const execute = async (runId: string) => {
    let run = await runRow(runId);
    if (run.status !== "queued") return;
    const s = await settings();
    const ac = new AbortController();
    controllers.set(runId, ac);
    const timer = setTimeout(() => ac.abort(new Error("실행 시간 제한")), s.maxDurationSec * 1000);
    timer.unref();
    await setStatus(runId, "running", { turnStartedAt: new Date() });
    const state = {
      tainted: run.tainted,
      runAllowed: runAllowedOf(run.events),
      windowCalls: new Set<string>(),
      mcpCalls: 0,
      maxMcp: s.maxMcpCallsPerRun,
      tokens: run.inputTokens + run.outputTokens,
    };
    try {
      const skills = z
        .array(z.object({ name: z.string(), description: z.string() }))
        .parse(run.skills);
      const runCtx: RunContext = {
        runId,
        settings: s,
        skills,
        isTainted: () => state.tainted,
        markTainted: () => {
          state.tainted = true;
        },
      };
      // 자동화 run은 규칙이 정한 도구 범위로 좁힌다 (ADR 050)
      const entries = scopeTools(
        await deps.tools(runCtx),
        run.origin === null ? null : run.toolScope,
      );
      const allowed = autoAllowOf(run);
      toolFieldsCache = new Map(entries.map((e) => [e.name, e.userFields]));
      const byName = new Map(entries.map((e) => [e.name, e]));
      let messages = parseMessages(run.messages);

      // 메모리 recall: 사용자 발화마다 (마지막 user 메시지로)
      let memoryBlock = "";
      const lastUser = messages.toReversed().find((m) => m.role === "user");
      const lastIsUser = messages.at(-1)?.role === "user";
      if (deps.memory !== null && s.memoryEnabled && lastIsUser && lastUser !== undefined) {
        const rec = await deps.memory.recall(recallQuery(messages), s).catch(() => null);
        if (rec !== null && rec.count > 0) {
          memoryBlock = rec.block;
          await pushEvents(runId, [
            { type: "memory", at: now(), count: rec.count, tainted: rec.tainted },
          ]);
          if (rec.tainted && !state.tainted) {
            state.tainted = true;
            await db
              .update(schema.agentRuns)
              .set({ tainted: true })
              .where(eq(schema.agentRuns.id, runId));
          }
        }
      }

      const { model } = await deps.llm.getModel("agent", { runId });
      if (lastIsUser) {
        // 시각/메모리는 이 턴의 사용자 메시지에 붙여 저장한다. 시스템 프롬프트와 이전 기록이 그대로라
        // 다음 스텝/턴에서 provider 프롬프트 캐시가 맞는다
        const context = buildTurnContext({
          now: new Date(),
          timezone: await deps.timezone(),
          memoryBlock,
        });
        messages = withTurnContext(messages, context);
      }
      // 대화 압축 (ADR 065): 모델에 보내는 보기만 바꾸고 저장하는 messages는 원문 그대로다
      const compaction = await maybeCompact(run, messages, s, state.tainted);
      const instructions = buildInstructions({
        skills,
        tools: entries.map((e) => e.name),
        profile: s.agentProfile,
        ...(compaction === null ? {} : { summary: summaryBlock(compaction) }),
      });
      const view = viewOf(messages, compaction);
      const tools = buildToolSet(run, entries, state);
      const remaining = Math.max(1, s.maxSteps - run.steps);

      const pendingApprovals: Array<{
        approvalId: string;
        toolCallId: string;
        toolName: string;
        input: unknown;
      }> = [];
      let deltaBuf = "";
      let textBuf = "";
      let flushTimer: NodeJS.Timeout | null = null;
      const flushDelta = () => {
        if (deltaBuf !== "") publish({ kind: "delta", runId, text: deltaBuf });
        deltaBuf = "";
        flushTimer = null;
      };
      let streamError: string | null = null;
      let wrappingUp = false;

      const result = streamText({
        model,
        instructions,
        messages: view,
        tools,
        toolApproval: async ({ toolCall }) => {
          const e = byName.get(toolCall.toolName);
          if (e === undefined) return "denied";
          const risk = maxRisk(e.risk, (await e.riskFor?.(toolCall.input)) ?? "read");
          const gate = gateFor({
            risk,
            baseRisk: e.baseRisk,
            tainted: state.tainted,
            autoAllowed: allowed.has(e.name),
            runAllowed: state.runAllowed.has(e.name),
          });
          if (gate === "auto") return "not-applicable";
          // 사용자가 중간에 끌 수 있으니 호출마다 DB에서 다시 읽는다
          if (
            windowApproves({
              until: await autoApproveUntilOf(runId),
              now: new Date(),
              userRun: run.origin === null,
              hasUserFields: (e.userFields?.length ?? 0) > 0,
            })
          ) {
            state.windowCalls.add(toolCall.toolCallId);
            return "not-applicable";
          }
          return "user-approval";
        },
        stopWhen: isStepCount(remaining),
        // T15.6: 스텝 한도의 마지막 스텝이나 토큰 예산 90%에 닿으면 도구를 끄고 한 일/남은 일을 정리하게 한다.
        // 도구 정의는 그대로 두어(toolChoice만 none) 프롬프트 캐시와 도구 호출 기록이 유지된다
        // 마무리 지시는 시스템 프롬프트가 아니라 이 스텝의 마지막 사용자 메시지로 붙인다: 시스템 프롬프트 캐시가 유지되고,
        // 시스템 지시만으로는 일부 모델(DeepSeek)이 도구 호출 마크업을 글로 흘렸다 (평가 hard-step-limit)
        prepareStep: ({ stepNumber, messages: stepMessages }) => {
          if (
            !wrapUpNeeded({
              stepNumber,
              remaining,
              tokens: state.tokens,
              maxTokens: s.maxTokensPerRun,
            })
          )
            return {};
          wrappingUp = true;
          return {
            toolChoice: "none",
            messages: [...stepMessages, { role: "user", content: WRAP_UP_INSTRUCTIONS }],
          };
        },
        // T15.7: provider-default면 넘기지 않는다 (모델 기본값)
        ...(s.reasoning === "provider-default" ? {} : { reasoning: s.reasoning }),
        abortSignal: ac.signal,
        maxRetries: 1,
      });
      for await (const part of result.stream) {
        if (part.type === "text-delta") {
          deltaBuf += part.text;
          textBuf += part.text;
          flushTimer ??= setTimeout(flushDelta, 80);
        } else if (part.type === "text-end") {
          if (textBuf.trim() !== "")
            await pushEvents(runId, [{ type: "assistant", at: now(), text: textBuf }]);
          textBuf = "";
        } else if (part.type === "tool-approval-request" && part.isAutomatic !== true) {
          pendingApprovals.push({
            approvalId: part.approvalId,
            toolCallId: part.toolCall.toolCallId,
            toolName: part.toolCall.toolName,
            input: part.toolCall.input,
          });
        } else if (part.type === "finish-step") {
          const used = (part.usage.inputTokens ?? 0) + (part.usage.outputTokens ?? 0);
          state.tokens += used;
          await db
            .update(schema.agentRuns)
            .set({
              steps: sql`${schema.agentRuns.steps} + 1`,
              inputTokens: sql`${schema.agentRuns.inputTokens} + ${part.usage.inputTokens ?? 0}`,
              outputTokens: sql`${schema.agentRuns.outputTokens} + ${part.usage.outputTokens ?? 0}`,
            })
            .where(eq(schema.agentRuns.id, runId));
          // 마무리 스텝은 도구 없이 끝나 루프도 여기서 끝나므로 중단하지 않는다 (답을 살린다).
          // toolChoice none인데 도구를 부르면 AI SDK가 ToolChoiceViolationError로 막는다
          if (state.tokens > s.maxTokensPerRun && !wrappingUp)
            ac.abort(new Error("토큰 예산을 넘었습니다"));
        } else if (part.type === "error") {
          streamError = errorText(part.error);
        }
      }
      if (flushTimer !== null) clearTimeout(flushTimer);
      flushDelta();
      if (textBuf.trim() !== "")
        await pushEvents(runId, [{ type: "assistant", at: now(), text: textBuf }]);
      if (streamError !== null) throw new Error(streamError);

      const response = await result.responseMessages;
      messages = [...messages, ...response];
      await db
        .update(schema.agentRuns)
        .set({ messages, updatedAt: sql`now()` })
        .where(eq(schema.agentRuns.id, runId));
      run = await runRow(runId);

      if (pendingApprovals.length > 0) {
        const auto: ToolApprovalResponse[] = [];
        for (const p of pendingApprovals) {
          const e = byName.get(p.toolName);
          const risk =
            e === undefined ? "external" : maxRisk(e.risk, (await e.riskFor?.(p.input)) ?? "read");
          const gate =
            e === undefined
              ? "approve_reauth"
              : gateFor({
                  risk,
                  baseRisk: e.baseRisk,
                  tainted: state.tainted,
                  autoAllowed: allowed.has(e.name),
                  runAllowed: state.runAllowed.has(e.name),
                });
          const r = await createApproval(run, p, e, risk, gate);
          if (r !== null) auto.push(r);
        }
        if (auto.length > 0) await appendApprovalResponses(runId, auto);
        // 승인 요청을 만드는 사이에 10분 자동 승인을 켰을 수 있다
        if (
          windowApproves({
            until: await autoApproveUntilOf(runId),
            now: new Date(),
            userRun: run.origin === null,
            hasUserFields: false,
          })
        )
          await approvePendingByWindow(runId);
        if (await allDecided(runId)) {
          await flushDecisions(runId);
          await setStatus(runId, "queued");
          await enqueue(runId);
        } else {
          await setStatus(runId, "waiting_approval", { turnStartedAt: null });
        }
        return;
      }
      await finish(run, "completed", null);
    } catch (err) {
      const aborted = ac.signal.aborted;
      const reason = aborted && ac.signal.reason instanceof Error ? ac.signal.reason.message : null;
      const current = await runRow(runId).catch(() => null);
      if (current?.status === "stopped") return;
      const r = current ?? run;
      if (aborted && reason === null) await finish(r, "stopped", null);
      else await finish(r, "failed", reason ?? errorText(err));
    } finally {
      clearTimeout(timer);
      controllers.delete(runId);
    }
  };

  /** 결정된 승인 응답을 messages에 붙인다 (한 tool 메시지로) */
  const appendApprovalResponses = async (runId: string, responses: ToolApprovalResponse[]) => {
    const run = await runRow(runId);
    const msgs = [...run.messages, { role: "tool", content: responses }];
    await db.update(schema.agentRuns).set({ messages: msgs }).where(eq(schema.agentRuns.id, runId));
  };

  const allDecided = async (runId: string) => {
    const pending = await db
      .select({ id: schema.agentApprovals.id })
      .from(schema.agentApprovals)
      .where(
        and(eq(schema.agentApprovals.runId, runId), eq(schema.agentApprovals.status, "pending")),
      );
    return pending.length === 0;
  };

  const autoApproveUntilOf = async (runId: string): Promise<Date | null> => {
    const [r] = await db
      .select({ until: schema.agentRuns.autoApproveUntil })
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, runId));
    return r?.until ?? null;
  };

  /**
   * 10분 자동 승인 창으로 대기 중인 승인 요청을 승인한다 (ADR 063).
   * 사용자 입력이 필요한 도구와 입력 항목을 모르는 도구(재시작 직후)는 그대로 둔다
   */
  const approvePendingByWindow = async (runId: string) => {
    const rows = await db
      .select()
      .from(schema.agentApprovals)
      .where(
        and(eq(schema.agentApprovals.runId, runId), eq(schema.agentApprovals.status, "pending")),
      );
    for (const a of rows) {
      const fields = toolFieldsCache.get(a.toolName);
      if (!toolFieldsCache.has(a.toolName) || (fields?.length ?? 0) > 0) continue;
      const res = await db
        .update(schema.agentApprovals)
        .set({ status: "approved", decidedVia: "auto_window", decidedAt: new Date() })
        .where(and(eq(schema.agentApprovals.id, a.id), eq(schema.agentApprovals.status, "pending")))
        .returning({ id: schema.agentApprovals.id });
      if (res.length === 0) continue;
      await deps.audit.record({
        action: "agent.approval.decide",
        target: `${a.toolName}:${a.id}`,
        meta: { runId, approved: true, via: "auto_window", risk: a.risk },
      });
      await pushEvents(runId, [
        { type: "decision", at: now(), approvalId: a.id, approved: true, via: "auto_window" },
      ]);
      if (a.notificationId !== null)
        await deps.notifications.markRead(a.notificationId).catch(() => false);
    }
  };

  /** 아직 messages에 넣지 않은 결정들을 tool-approval-response로 붙인다 */
  const flushDecisions = async (runId: string) => {
    const run = await runRow(runId);
    const answered = new Set<string>();
    for (const m of run.messages) {
      const parsed = z
        .object({
          role: z.literal("tool"),
          content: z.array(z.object({ type: z.string(), approvalId: z.string().optional() })),
        })
        .safeParse(m);
      if (!parsed.success) continue;
      for (const c of parsed.data.content)
        if (c.type === "tool-approval-response" && c.approvalId !== undefined)
          answered.add(c.approvalId);
    }
    const rows = await db
      .select()
      .from(schema.agentApprovals)
      .where(
        and(
          eq(schema.agentApprovals.runId, runId),
          inArray(schema.agentApprovals.status, ["approved", "rejected", "expired"]),
        ),
      );
    const responses: ToolApprovalResponse[] = rows
      .filter((r) => !answered.has(r.sdkApprovalId))
      .map((r) => ({
        type: "tool-approval-response",
        approvalId: r.sdkApprovalId,
        approved: r.status === "approved",
        ...(r.status === "approved"
          ? {}
          : {
              reason:
                r.status === "expired" ? "승인 요청이 취소되었습니다" : "사용자가 거부했습니다",
            }),
      }));
    if (responses.length > 0) await appendApprovalResponses(runId, responses);
  };

  /** 결과가 없는 도구 호출(멈춘 run)에 "실행하지 않음" 결과를 붙인다. 새 사용자 메시지 앞에서 부른다 */
  const closeDanglingToolCalls = async (runId: string) => {
    const run = await runRow(runId);
    const part = z
      .object({
        type: z.string(),
        toolCallId: z.string().optional(),
        toolName: z.string().optional(),
      })
      .loose();
    const msg = z
      .object({ role: z.string(), content: z.union([z.string(), z.array(part)]) })
      .loose();
    const calls = new Map<string, string>();
    const results = new Set<string>();
    for (const m of run.messages) {
      const p = msg.safeParse(m);
      if (!p.success || typeof p.data.content === "string") continue;
      for (const c of p.data.content) {
        if (c.type === "tool-call" && c.toolCallId !== undefined)
          calls.set(c.toolCallId, c.toolName ?? "");
        if (c.type === "tool-result" && c.toolCallId !== undefined) results.add(c.toolCallId);
      }
    }
    const missing = [...calls].filter(([id]) => !results.has(id));
    if (missing.length === 0) return;
    const content = missing.map(([toolCallId, toolName]) => ({
      type: "tool-result",
      toolCallId,
      toolName,
      output: { type: "execution-denied", reason: "대화가 멈춰 실행하지 않았습니다" },
    }));
    await db
      .update(schema.agentRuns)
      .set({ messages: [...run.messages, { role: "tool", content }] })
      .where(eq(schema.agentRuns.id, runId));
  };

  const service: AgentService = {
    settings,
    onFinished: (fn) => {
      finishHooks.push(fn);
    },
    startAutomation: async (o) => {
      const s = await settings();
      const skills = await deps.skills(s);
      const [row] = await db
        .insert(schema.agentRuns)
        .values({
          title: o.title.replace(/\s+/g, " ").trim().slice(0, 80) || "자동화",
          status: "queued",
          skills,
          tainted: o.tainted,
          origin: o.origin,
          toolScope: o.toolScope,
          autoAllow: o.autoAllow,
        })
        .returning();
      if (row === undefined) throw new Error("run insert failed");
      await addUserMessage(row, o.text);
      await deps.audit.record({
        action: "agent.automation.start",
        target: row.id,
        meta: { origin: o.origin, toolScope: o.toolScope, autoAllow: o.autoAllow },
      });
      await enqueue(row.id);
      return { runId: row.id };
    },
    start: async (text, opts = {}) => {
      const s = await settings();
      const skills = await deps.skills(s);
      const title = (opts.title ?? text).replace(/\s+/g, " ").trim().slice(0, 80) || "새 대화";
      const [row] = await db
        .insert(schema.agentRuns)
        .values({ title, status: "queued", skills, tainted: opts.tainted === true })
        .returning();
      if (row === undefined) throw new Error("run insert failed");
      await addUserMessage(row, text);
      await enqueue(row.id);
      return { runId: row.id };
    },

    send: async (runId, text) => {
      const run = await runRow(runId);
      const st = statusOf(run.status);
      if (st === "running" || st === "queued" || st === "waiting_approval")
        throw new AppError(
          ErrorCode.Conflict,
          "에이전트가 아직 작업 중입니다. 끝나거나 멈춘 뒤에 보내세요",
        );
      // 멈출 때 남은 승인 요청(만료)에 먼저 응답을 붙여야 다음 호출에서 도구 결과 누락 오류가 나지 않는다
      await flushDecisions(runId);
      await closeDanglingToolCalls(runId);
      await addUserMessage(await runRow(runId), text);
      await enqueue(runId);
    },

    stop: async (runId) => {
      const run = await runRow(runId);
      const st = statusOf(run.status);
      if (st === "completed" || st === "failed" || st === "stopped") return;
      await db
        .update(schema.agentApprovals)
        .set({ status: "expired", decidedAt: new Date() })
        .where(
          and(eq(schema.agentApprovals.runId, runId), eq(schema.agentApprovals.status, "pending")),
        );
      await setStatus(runId, "stopped", { turnStartedAt: null });
      await pushEvents(runId, [{ type: "status", at: now(), status: "stopped" }]);
      controllers.get(runId)?.abort();
      await deps.audit.record({ action: "agent.stop", target: runId });
      if (run.origin !== null)
        for (const fn of finishHooks)
          await fn(runId, {
            status: "stopped",
            text: "",
            error: "에이전트 실행을 멈췄습니다",
          }).catch(() => undefined);
    },

    resume: async (runId) => {
      const run = await runRow(runId);
      const st = statusOf(run.status);
      if (st !== "stopped" && st !== "failed")
        throw new AppError(ErrorCode.Conflict, "멈춘 대화만 다시 시작할 수 있습니다");
      await flushDecisions(runId);
      await db
        .update(schema.agentRuns)
        .set({ status: "queued", steps: 0, error: null, updatedAt: sql`now()` })
        .where(eq(schema.agentRuns.id, runId));
      publish({ kind: "status", runId, status: "queued" });
      await enqueue(runId);
    },

    remove: async (runId) => {
      const run = await runRow(runId);
      controllers.get(runId)?.abort();
      await db.delete(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
      await deps.audit.record({ action: "agent.delete", target: runId });
    },

    list: async (limit) => {
      const rows = await db
        .select()
        .from(schema.agentRuns)
        .orderBy(desc(schema.agentRuns.updatedAt))
        .limit(limit);
      if (rows.length === 0) return [];
      const pend = await db
        .select({ runId: schema.agentApprovals.runId, n: sql<number>`count(*)::int` })
        .from(schema.agentApprovals)
        .where(
          and(
            inArray(
              schema.agentApprovals.runId,
              rows.map((r) => r.id),
            ),
            eq(schema.agentApprovals.status, "pending"),
          ),
        )
        .groupBy(schema.agentApprovals.runId);
      const byRun = new Map(pend.map((p) => [p.runId, p.n]));
      return rows.map((r) => summary(r, byRun.get(r.id) ?? 0));
    },

    get: async (runId) => {
      const r = await runRow(runId);
      const approvals = await db
        .select()
        .from(schema.agentApprovals)
        .where(eq(schema.agentApprovals.runId, runId))
        .orderBy(asc(schema.agentApprovals.createdAt));
      const [cost] = await db
        .select({
          c: sql<string | null>`sum(${schema.llmUsage.cost})`,
          n: sql<number>`count(*) filter (where ${schema.llmUsage.cost} is null)::int`,
        })
        .from(schema.llmUsage)
        .where(eq(schema.llmUsage.runId, runId));
      const events: AgentEvent[] = [];
      for (const e of r.events) {
        const p = z.custom<AgentEvent>(() => true).safeParse(e);
        if (p.success) events.push(p.data);
      }
      return {
        ...summary(r, approvals.filter((a) => a.status === "pending").length),
        events,
        approvals: approvals.map((a) => toApproval(a, toolFieldsCache.get(a.toolName))),
        skills: z.array(z.object({ name: z.string(), description: z.string() })).parse(r.skills),
        cost: cost?.c === null || cost?.c === undefined ? null : Number(cost.c),
        fromAutomation: r.origin !== null,
        autoApproveUntil:
          r.autoApproveUntil !== null && r.autoApproveUntil > new Date()
            ? r.autoApproveUntil.toISOString()
            : null,
      };
    },

    pendingApprovals: async () => {
      const rows = await db
        .select()
        .from(schema.agentApprovals)
        .where(eq(schema.agentApprovals.status, "pending"))
        .orderBy(asc(schema.agentApprovals.createdAt));
      return rows.map((a) => toApproval(a, toolFieldsCache.get(a.toolName)));
    },

    decide: async (approvalId, d) => {
      const a = await db.query.agentApprovals.findFirst({
        where: eq(schema.agentApprovals.id, approvalId),
      });
      if (a === undefined) throw new AppError(ErrorCode.NotFound, "승인 요청을 찾을 수 없습니다");
      if (a.status !== "pending")
        throw new AppError(ErrorCode.Conflict, "이미 처리된 승인 요청입니다");
      if (d.approved && a.requiresReauth) {
        // destructive/external은 앱에서 재인증한 뒤에만 (알림 액션으로는 거부만 된다)
        if (d.via !== "app")
          throw new AppError(ErrorCode.Forbidden, "이 작업은 앱에서 본인 확인 후 승인해야 합니다");
        if (!d.reauthed)
          throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
      }
      const remember = d.remember === true;
      if (remember && (!d.approved || !canAutoApprove(a)))
        throw new AppError(ErrorCode.BadRequest, "이 승인 요청은 자동 승인으로 바꿀 수 없습니다");
      const res = await db
        .update(schema.agentApprovals)
        .set({
          status: d.approved ? "approved" : "rejected",
          decidedVia: d.via,
          decidedAt: new Date(),
        })
        .where(
          and(
            eq(schema.agentApprovals.id, approvalId),
            eq(schema.agentApprovals.status, "pending"),
          ),
        )
        .returning({ id: schema.agentApprovals.id });
      if (res.length === 0) throw new AppError(ErrorCode.Conflict, "이미 처리된 승인 요청입니다");
      if (d.approved && d.userInput !== undefined && Object.keys(d.userInput).length > 0) {
        userInputs.set(approvalId, d.userInput);
        // 오래 남지 않게 (승인 후 바로 실행된다)
        setTimeout(() => userInputs.delete(approvalId), 10 * 60_000).unref();
      }
      await deps.audit.record({
        action: "agent.approval.decide",
        target: `${a.toolName}:${approvalId}`,
        meta: {
          runId: a.runId,
          approved: d.approved,
          via: d.via,
          risk: a.risk,
          ...(remember ? { remember: true } : {}),
        },
      });
      await pushEvents(a.runId, [
        {
          type: "decision",
          at: now(),
          approvalId,
          approved: d.approved,
          via: d.via,
          ...(remember ? { remember: true } : {}),
        },
      ]);
      if (a.notificationId !== null)
        await deps.notifications.markRead(a.notificationId).catch(() => false);
      if (remember) {
        // 같은 턴에 함께 기다리던 같은 도구의 승인 요청도 승인한다
        const siblings = await db
          .update(schema.agentApprovals)
          .set({ status: "approved", decidedVia: d.via, decidedAt: new Date() })
          .where(
            and(
              eq(schema.agentApprovals.runId, a.runId),
              eq(schema.agentApprovals.toolName, a.toolName),
              eq(schema.agentApprovals.risk, "read"),
              eq(schema.agentApprovals.requiresReauth, false),
              eq(schema.agentApprovals.status, "pending"),
            ),
          )
          .returning();
        for (const s of siblings) {
          await deps.audit.record({
            action: "agent.approval.decide",
            target: `${s.toolName}:${s.id}`,
            meta: { runId: s.runId, approved: true, via: d.via, risk: s.risk, remember: true },
          });
          await pushEvents(a.runId, [
            { type: "decision", at: now(), approvalId: s.id, approved: true, via: d.via },
          ]);
          if (s.notificationId !== null)
            await deps.notifications.markRead(s.notificationId).catch(() => false);
        }
      }
      const run = await runRow(a.runId);
      if (statusOf(run.status) === "waiting_approval" && (await allDecided(a.runId))) {
        await flushDecisions(a.runId);
        await setStatus(a.runId, "queued");
        await enqueue(a.runId);
      }
    },

    setAutoApprove: async (runId, d) => {
      const run = await runRow(runId);
      if (run.origin !== null)
        throw new AppError(
          ErrorCode.Forbidden,
          "자동화가 시작한 대화에는 자동 승인을 켤 수 없습니다",
        );
      if (d.enabled && !d.reauthed)
        throw new AppError(ErrorCode.ReauthRequired, "자동 승인을 켜려면 본인 확인이 필요합니다");
      const until = d.enabled ? new Date(Date.now() + AUTO_APPROVE_WINDOW_MS) : null;
      await db
        .update(schema.agentRuns)
        .set({ autoApproveUntil: until, updatedAt: sql`now()` })
        .where(eq(schema.agentRuns.id, runId));
      await deps.audit.record({
        action: "agent.auto_approve",
        target: runId,
        meta: { enabled: d.enabled, ...(until === null ? {} : { until: until.toISOString() }) },
      });
      await pushEvents(runId, [
        { type: "auto-approve", at: now(), until: until?.toISOString() ?? null },
      ]);
      if (until !== null) {
        await approvePendingByWindow(runId);
        const fresh = await runRow(runId);
        if (statusOf(fresh.status) === "waiting_approval" && (await allDecided(runId))) {
          await flushDecisions(runId);
          await setStatus(runId, "queued");
          await enqueue(runId);
        }
      }
      return { until: until?.toISOString() ?? null };
    },

    execute,

    recover: async () => {
      // gateway가 실행 중에 꺼졌으면 running/queued run을 다시 큐에 넣는다
      const rows = await db
        .select({ id: schema.agentRuns.id, status: schema.agentRuns.status })
        .from(schema.agentRuns)
        .where(inArray(schema.agentRuns.status, ["running", "queued"]));
      for (const r of rows) {
        await db
          .update(schema.agentRuns)
          .set({ status: "queued" })
          .where(eq(schema.agentRuns.id, r.id));
        await enqueue(r.id).catch(() => undefined);
      }
    },

    toolCatalog: async () => {
      const s = await settings();
      const entries = await deps.tools({
        runId: "00000000-0000-0000-0000-000000000000",
        settings: s,
        skills: [],
        isTainted: () => false,
        markTainted: () => undefined,
      });
      return entries.map((e) => ({
        name: e.name,
        description: e.description,
        risk: e.risk,
        source: e.source,
        untrusted: e.untrusted,
      }));
    },
  };

  deps.notifications.registerActionHandler("agent.approval", async (notificationId, actionId) => {
    const a = await db.query.agentApprovals.findFirst({
      where: eq(schema.agentApprovals.notificationId, notificationId),
    });
    if (a === undefined || a.status !== "pending") return;
    await service.decide(a.id, {
      approved: actionId === "approve",
      via: "notification",
      reauthed: false,
    });
  });

  return service;
}
