import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, like, lt, or, schema, sql, sum, type Database } from "@desk/db";
import { generateText, streamText, type LanguageModel } from "@desk/llm";
import {
  manifest as aiActionsManifest,
  type AiActionSettings,
} from "@desk/module-ai-actions/manifest";
import {
  AI_ACTIONS,
  AI_ACTION_IDS,
  classifyResultSchema,
  extractResultSchema,
  optionSchemas,
  runResultSchema,
  type ActionList,
  type AiActionId,
  type AiTarget,
  type RunMeta,
  type RunResult,
} from "@desk/module-ai-actions/shared/actions";
import type { ModuleResources, RemovedResource } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import type { LlmService } from "../llm/service.ts";
import type { Logger } from "../logger.ts";
import type { AiPolicyService } from "./policy.ts";
import { extractJson, planAction, type ActionPlan } from "./prompts.ts";

// AI 액션 실행기 (SPEC 7.17, T10.14~T10.18, ADR 045) 🔒
// - 서버가 대상 내용을 직접 읽는다(클라이언트가 보낸 본문을 믿지 않는다). 메일은 정화한 텍스트다.
// - 도구 없음. 결과만 만들고 어떤 쓰기도 하지 않는다(캐시와 사용량 기록 제외). 적용은 각 앱의 기존 API로 한다.
// - AI 금지 폴더의 항목은 거부한다.

export const AI_ACTIONS_MODULE_ID = "ai-actions";
export const AI_CACHE_SWEEP_JOB = "ai-actions.cache-sweep";

export const aiActionSettingsSchema = aiActionsManifest.settings.schema;

export interface PreparedRun {
  actionId: AiActionId;
  target: AiTarget;
  options: Record<string, unknown>;
  plan: ActionPlan;
  key: string;
  title: string;
  etag: string | null;
  regenerate: boolean;
}

export interface RunSink {
  meta: (m: RunMeta) => Promise<void>;
  delta: (text: string) => Promise<void>;
  result: (r: RunResult) => Promise<void>;
}

export interface AiActionService {
  list: () => Promise<ActionList>;
  /** 검증, 내용 읽기, AI 금지 확인, 모델 확인. 문제가 있으면 AppError (스트림을 열기 전) */
  prepare: (req: {
    actionId: AiActionId;
    target: AiTarget;
    options: Record<string, unknown>;
    regenerate: boolean;
  }) => Promise<PreparedRun>;
  /** 캐시가 있으면 바로, 없으면 LLM을 불러 결과를 보낸다 */
  run: (p: PreparedRun, sink: RunSink, signal: AbortSignal) => Promise<void>;
  clearCache: () => Promise<number>;
  /** 만료된 캐시와 대상이 사라진 캐시를 지운다 */
  sweep: () => Promise<{ expired: number; orphaned: number }>;
  onRemoved: (items: RemovedResource[]) => Promise<void>;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** 캐시 키: 액션/옵션/모델/프롬프트 버전/입력 해시 (SPEC 7.17) */
export function cacheKey(parts: {
  actionId: string;
  options: Record<string, unknown>;
  modelRef: string;
  promptVersion: string;
  input: string;
}): string {
  const opts = Object.fromEntries(
    Object.entries(parts.options).toSorted(([a], [b]) => a.localeCompare(b)),
  );
  return sha256(
    JSON.stringify([
      parts.actionId,
      opts,
      parts.modelRef,
      parts.promptVersion,
      sha256(parts.input),
    ]),
  );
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

/** 구조화 결과 검증 (T10.16). 분류는 목록 밖 라벨을 받지 않는다 (대소문자/공백 차이는 맞춰 준다) */
export function parseStructured(
  kind: "classify" | "extract",
  text: string,
  labels: string[],
): RunResult {
  const raw = extractJson(text);
  if (kind === "classify") {
    const r = classifyResultSchema.parse(raw);
    const hit = labels.find((l) => l.trim().toLowerCase() === r.label.trim().toLowerCase());
    if (hit === undefined) throw new Error(`라벨 목록에 없는 값입니다: ${r.label.slice(0, 40)}`);
    return { kind: "classify", data: { ...r, label: hit } };
  }
  return { kind: "extract", data: extractResultSchema.parse(raw) };
}

/** 모델 응답이 출력 상한에서 잘렸다 (#19). 같은 상한으로 다시 불러도 같으므로 재시도하지 않는다 */
export class TruncatedOutputError extends Error {
  override name = "TruncatedOutputError";
  readonly limit: number;
  constructor(limit: number) {
    super(`모델 응답이 출력 상한(${limit} 토큰)에서 잘렸습니다. maxOutputTokens를 늘려 주세요`);
    this.limit = limit;
  }
}

/** 형식을 고쳐 달라고 다시 불러도 구조화 결과를 꺼내지 못했다 */
export class StructuredOutputError extends Error {
  override name = "StructuredOutputError";
}

/**
 * 구조화 결과 생성 (T10.16). 형식 오류면 이유를 붙여 한 번 더 부른다.
 * 응답이 출력 상한에서 잘렸으면 형식 오류가 아니라 `TruncatedOutputError`로 바로 실패한다.
 * LLM 호출 오류는 그대로 올린다.
 */
export async function generateStructured(opts: {
  model: LanguageModel;
  plan: ActionPlan;
  kind: "classify" | "extract";
  labels: string[];
  signal: AbortSignal;
}): Promise<RunResult> {
  const { plan } = opts;
  let prompt = plan.prompt;
  let last: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await generateText({
      model: opts.model,
      instructions: plan.system,
      prompt,
      maxOutputTokens: plan.maxOutputTokens,
      abortSignal: opts.signal,
      maxRetries: 1,
    });
    try {
      return parseStructured(opts.kind, r.text, opts.labels);
    } catch (err) {
      if (r.finishReason === "length") throw new TruncatedOutputError(plan.maxOutputTokens);
      last = err;
      prompt = `${plan.prompt}\n\n[이전 응답이 형식에 맞지 않았다: ${errorText(err).slice(0, 200)}. 설명 없이 JSON 하나만 출력하라.]`;
    }
  }
  throw new StructuredOutputError(`AI 결과 형식이 올바르지 않습니다 (${errorText(last)})`);
}

function todayIn(tz: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function createAiActionService(deps: {
  db: Database;
  llm: LlmService;
  resources: ModuleResources;
  policy: AiPolicyService;
  settings: () => Promise<AiActionSettings>;
  timezone: () => Promise<string>;
  logger: Logger;
}): AiActionService {
  const { db, llm, logger } = deps;

  const costOf = async (runId: string): Promise<string | null> => {
    // 사용량 기록은 비동기라 잠깐 기다린다 (없으면 null)
    for (let i = 0; i < 5; i++) {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int`, cost: sum(schema.llmUsage.cost) })
        .from(schema.llmUsage)
        .where(eq(schema.llmUsage.runId, runId));
      if ((row?.n ?? 0) > 0) return row?.cost ?? null;
      await new Promise((r) => setTimeout(r, 40));
    }
    return null;
  };

  const service: AiActionService = {
    list: async () => {
      const s = await deps.settings();
      return {
        items: AI_ACTION_IDS.map((id) => ({ ...AI_ACTIONS[id], kinds: [...AI_ACTIONS[id].kinds] })),
        available: (await llm.available("fast")) || (await llm.available("summary")),
        labels: s.classifyLabels,
        translateTarget: s.translateTarget,
      };
    },

    prepare: async (req) => {
      const def = AI_ACTIONS[req.actionId];
      if (!def.kinds.includes(req.target.kind))
        throw new AppError(ErrorCode.ValidationFailed, `'${def.title}'은 이 항목에 쓸 수 없습니다`);
      const parsedOpts = optionSchemas[req.actionId].safeParse(req.options);
      if (!parsedOpts.success)
        throw new AppError(ErrorCode.ValidationFailed, "AI 액션 옵션 형식이 올바르지 않습니다");
      const options: Record<string, unknown> = { ...parsedOpts.data };
      const s = await deps.settings();
      if (req.actionId === "classify" && options["labels"] === undefined)
        options["labels"] = s.classifyLabels;

      // 🔒 AI 금지 폴더: 내용을 읽기 전에 판단한다
      const verdict = await deps.policy.check(req.target);
      if (!verdict.allowed)
        throw new AppError(ErrorCode.Forbidden, verdict.reason ?? "AI 금지 항목입니다");
      const content = await deps.resources.read(req.target);
      if (content === null) throw new AppError(ErrorCode.NotFound, "대상을 찾을 수 없습니다");
      // 읽는 사이 옮겨졌을 수 있어 범위로 한 번 더 본다
      if (content.scope !== undefined && !(await deps.policy.check(content.scope)).allowed)
        throw new AppError(ErrorCode.Forbidden, "AI 금지 항목입니다");
      if (content.text.trim() === "")
        throw new AppError(ErrorCode.ValidationFailed, "내용이 비어 있습니다");

      const tz = await deps.timezone();
      const plan = planAction(req.actionId, options, {
        kind: req.target.kind,
        title: content.title,
        text: content.text,
        today: todayIn(tz),
        tz,
        labels: s.classifyLabels,
      });
      // 모델이 없으면 여기서 LlmNotConfigured
      const m = await llm.getModel(plan.purpose, { feature: `ai_action:${req.actionId}` });
      const key = cacheKey({
        actionId: req.actionId,
        options,
        modelRef: m.modelRef,
        promptVersion: plan.promptVersion,
        input: `${plan.system}\n\n${plan.prompt}`,
      });
      return {
        actionId: req.actionId,
        target: req.target,
        options,
        plan,
        key,
        title: content.title,
        etag: content.etag ?? null,
        regenerate: req.regenerate,
      };
    },

    run: async (p, sink, signal) => {
      if (!p.regenerate) {
        const hit = await db.query.aiActionCache.findFirst({
          where: and(
            eq(schema.aiActionCache.key, p.key),
            sql`${schema.aiActionCache.expiresAt} > now()`,
          ),
        });
        const cached = hit === undefined ? null : runResultSchema.safeParse(hit.result);
        if (hit !== undefined && cached?.success === true) {
          await sink.meta({
            cached: true,
            model: hit.modelRef,
            createdAt: hit.createdAt.toISOString(),
            etag: p.etag,
            title: p.title,
          });
          await sink.result(cached.data);
          return;
        }
      }
      const runId = randomUUID();
      const m = await llm.getModel(p.plan.purpose, {
        feature: `ai_action:${p.actionId}`,
        runId,
      });
      await sink.meta({
        cached: false,
        model: `${m.providerId}/${m.modelId}`,
        createdAt: new Date().toISOString(),
        etag: p.etag,
        title: p.title,
      });
      const structured = AI_ACTIONS[p.actionId].structured;
      const labels = Array.isArray(p.options["labels"])
        ? p.options["labels"].filter((x): x is string => typeof x === "string")
        : [];
      let result: RunResult;
      if (structured === null) {
        const r = streamText({
          model: m.model,
          instructions: p.plan.system,
          prompt: p.plan.prompt,
          maxOutputTokens: p.plan.maxOutputTokens,
          abortSignal: signal,
          maxRetries: 1,
        });
        let text = "";
        let failure: string | null = null;
        for await (const part of r.stream) {
          if (part.type === "text-delta") {
            text += part.text;
            await sink.delta(part.text);
          } else if (part.type === "error") failure = errorText(part.error);
        }
        if (failure !== null) throw new AppError(ErrorCode.Unavailable, failure);
        if (signal.aborted) return;
        result = { kind: "text", text: text.trim() };
      } else {
        try {
          result = await generateStructured({
            model: m.model,
            plan: p.plan,
            kind: structured,
            labels,
            signal,
          });
        } catch (err) {
          if (err instanceof StructuredOutputError) {
            logger.warn(
              { err: err.message, action: p.actionId },
              "ai action structured parse failed",
            );
            throw new AppError(
              ErrorCode.Unavailable,
              "AI 결과 형식이 올바르지 않습니다. 다시 생성해 보세요",
            );
          }
          throw new AppError(ErrorCode.Unavailable, errorText(err));
        }
      }
      await sink.result(result);
      const s = await deps.settings();
      const cost = await costOf(runId);
      const values = {
        key: p.key,
        actionId: p.actionId,
        resourceKind: p.target.kind,
        resourceId: p.target.id,
        modelRef: `${m.providerId}/${m.modelId}`,
        promptVersion: p.plan.promptVersion,
        result,
        cost,
        expiresAt: new Date(Date.now() + s.cacheTtlDays * 86_400_000),
      };
      await db
        .insert(schema.aiActionCache)
        .values(values)
        .onConflictDoUpdate({
          target: schema.aiActionCache.key,
          set: { ...values, createdAt: sql`now()` },
        });
    },

    clearCache: async () => {
      const rows = await db
        .delete(schema.aiActionCache)
        .returning({ key: schema.aiActionCache.key });
      return rows.length;
    },

    sweep: async () => {
      const expired = await db
        .delete(schema.aiActionCache)
        .where(lt(schema.aiActionCache.expiresAt, new Date()))
        .returning({ key: schema.aiActionCache.key });
      // 대상이 사라진 결과(원문에서 파생된 민감 데이터)도 지운다
      const targets = await db
        .selectDistinct({
          kind: schema.aiActionCache.resourceKind,
          id: schema.aiActionCache.resourceId,
        })
        .from(schema.aiActionCache);
      let orphaned = 0;
      for (const t of targets) {
        if (t.kind !== "mail" && t.kind !== "note") continue;
        const info = await deps.resources.describe({ kind: t.kind, id: t.id });
        if (info !== null) continue;
        const rows = await db
          .delete(schema.aiActionCache)
          .where(
            and(
              eq(schema.aiActionCache.resourceKind, t.kind),
              eq(schema.aiActionCache.resourceId, t.id),
            ),
          )
          .returning({ key: schema.aiActionCache.key });
        orphaned += rows.length;
      }
      return { expired: expired.length, orphaned };
    },

    onRemoved: async (items) => {
      // 메모는 파일 볼륨의 .md라 파일 삭제도 메모 캐시를 지운다
      const mail: string[] = [];
      const notes: string[] = [];
      const prefixes: string[] = [];
      for (const i of items) {
        if ("prefix" in i) prefixes.push(i.prefix.replace(/\/+$/, ""));
        else if (i.kind === "mail") mail.push(i.id);
        else if (i.kind === "note" || i.kind === "file") notes.push(i.id);
      }
      const c = schema.aiActionCache;
      const conds = [
        ...(mail.length === 0
          ? []
          : [and(eq(c.resourceKind, "mail"), inArray(c.resourceId, mail))]),
        ...(notes.length === 0
          ? []
          : [and(eq(c.resourceKind, "note"), inArray(c.resourceId, notes))]),
        ...prefixes
          .filter((p) => p !== "")
          .map((p) =>
            and(
              eq(c.resourceKind, "note"),
              or(eq(c.resourceId, p), like(c.resourceId, `${p.replace(/[\\%_]/g, "\\$&")}/%`)),
            ),
          ),
      ];
      if (conds.length === 0) return;
      await db.delete(c).where(or(...conds));
    },
  };
  return service;
}
