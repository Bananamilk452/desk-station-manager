import { and, asc, desc, eq, gte, schema, sql, type Database } from "@desk/db";
import {
  computeCost,
  createTrackedModel,
  generateText,
  listProviderModels,
  missingFields,
  ProviderConfigError,
  providerEntry,
  serializeRegistry,
  splitProviderValues,
  type FetchFn,
  type LanguageModel,
  type ModelPrice,
  type ProviderValues,
  type UsageEvent,
} from "@desk/llm";
import {
  AppError,
  ErrorCode,
  LLM_PURPOSE_IDS,
  LLM_PURPOSE_LABELS,
  llmSettingsSchema,
  type LlmModel,
  type LlmOverview,
  type LlmProvider,
  type LlmPurposeId,
  type LlmSettings,
  type ModelPriceItem,
  type UsageGroup,
  type UsageSummary,
} from "@desk/shared";
import { z } from "zod";
import type { SecretStore } from "../core/secrets.ts";
import type { SettingsService } from "../core/settings.ts";
import type { Logger } from "../logger.ts";
import type { NotificationService } from "../notifications/service.ts";
import { PRICE_SNAPSHOT } from "./prices.ts";

// llm 코어 서비스 (SPEC 7.9, T6.1~T6.13, ADR 034). provider/모델/단가/사용량/예산을 관리하고 getModel(purpose)를 준다.

export const LLM_MODULE_ID = "llm";
const SECRET_PREFIX = "llm.provider:";
const secretKey = (id: string, field: string) => `${SECRET_PREFIX}${id}:${field}`;

export interface GetModelOptions {
  runId?: string | null;
  /** 사용량에 남길 용도 (기본: purpose) */
  feature?: string;
}

export interface ResolvedModel {
  model: LanguageModel;
  providerId: string;
  modelId: string;
  modelRef: string;
}

export interface LlmService {
  overview: () => Promise<LlmOverview>;
  settings: () => Promise<LlmSettings>;
  saveSettings: (v: LlmSettings) => Promise<LlmSettings>;
  createProvider: (input: {
    providerId: string;
    label: string;
    values: Record<string, string>;
  }) => Promise<string>;
  updateProvider: (
    id: string,
    input: { label?: string; enabled?: boolean; values?: Record<string, string> },
  ) => Promise<void>;
  deleteProvider: (id: string) => Promise<void>;
  testProvider: (id: string) => Promise<{ ok: boolean; message: string }>;
  listRemoteModels: (id: string) => Promise<string[]>;
  addModels: (
    providerRef: string,
    models: Array<{ modelId: string; label?: string | null | undefined }>,
  ) => Promise<void>;
  deleteModel: (id: string) => Promise<void>;
  prices: () => Promise<ModelPriceItem[]>;
  upsertPrice: (
    p: Omit<ModelPrice, "currency"> & { providerId: string; modelId: string; currency: string },
  ) => Promise<void>;
  deletePrice: (id: string) => Promise<void>;
  /** 용도별 기본 모델 (사용량 미들웨어 포함). 설정이 없으면 LlmNotConfigured */
  getModel: (purpose: LlmPurposeId, opts?: GetModelOptions) => Promise<ResolvedModel>;
  available: (purpose: LlmPurposeId) => Promise<boolean>;
  usageSummary: (range: "day" | "week" | "month", tz: string) => Promise<UsageSummary>;
  seedPrices: () => Promise<number>;
  /** 테스트: 모델 생성을 바꿔 끼운다 */
  setModelFactory: (f: ModelFactory | null) => void;
}

export type ModelFactory = (args: {
  providerId: string;
  values: ProviderValues;
  modelId: string;
  onUsage: (e: UsageEvent) => void;
  guard: () => Promise<void>;
}) => LanguageModel;

export interface LlmServiceDeps {
  db: Database;
  secrets: SecretStore;
  settings: SettingsService;
  notifications: NotificationService;
  logger: Logger;
  fetchFn?: FetchFn;
  /** 내부 호스트명 예외 (E2E 목 LLM 서버) */
  allowInternalHosts?: string[];
}

function toConfig(v: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x;
  return out;
}

function errMessage(err: unknown): string {
  if (err instanceof ProviderConfigError || err instanceof AppError) return err.message;
  if (err instanceof Error) {
    // AI SDK APICallError 등: 상태 코드만 남기고 본문/URL은 버린다
    const status =
      "statusCode" in err && typeof err.statusCode === "number" ? err.statusCode : null;
    if (status === 401 || status === 403) return `인증 실패 (${status}): API 키를 확인하세요`;
    if (status !== null) return `provider 오류 (${status})`;
    if (err.name === "AbortError" || err.name === "TimeoutError") return "시간 초과";
    return "provider에 연결하지 못했습니다";
  }
  return "알 수 없는 오류";
}

function group(
  key: string,
  label: string,
  r: {
    calls: number;
    input: string | number;
    output: string | number;
    cost: string;
    unpriced: number;
  },
): UsageGroup {
  return {
    key,
    label,
    calls: r.calls,
    inputTokens: Number(r.input),
    outputTokens: Number(r.output),
    cost: Number(r.cost),
    unpricedCalls: r.unpriced,
  };
}

function purposeLabel(k: string): string {
  const id = LLM_PURPOSE_IDS.find((p) => p === k);
  return id === undefined ? k : LLM_PURPOSE_LABELS[id];
}

const secretFields = (providerId: string) =>
  providerEntry(providerId)
    .fields.filter((f) => f.secret)
    .map((f) => f.name);

export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function createLlmService(deps: LlmServiceDeps): LlmService {
  const { db, secrets, logger } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  let factory: ModelFactory | null = null;

  const settings = async (): Promise<LlmSettings> =>
    llmSettingsSchema.parse(await deps.settings.getValues(LLM_MODULE_ID));

  const providerRow = async (id: string) => {
    const row = await db.query.llmProviders.findFirst({ where: eq(schema.llmProviders.id, id) });
    if (row === undefined) throw new AppError(ErrorCode.NotFound, "provider를 찾을 수 없습니다");
    return row;
  };

  const values = async (row: typeof schema.llmProviders.$inferSelect): Promise<ProviderValues> => {
    const out: ProviderValues = { ...toConfig(row.config) };
    for (const f of secretFields(row.providerId)) {
      const v = await secrets.get(secretKey(row.id, f));
      if (v !== null) out[f] = v;
    }
    return out;
  };

  const priceOf = async (providerId: string, modelId: string): Promise<ModelPrice | null> => {
    const row = await db.query.modelPrices.findFirst({
      where: and(
        eq(schema.modelPrices.providerId, providerId),
        eq(schema.modelPrices.modelId, modelId),
      ),
    });
    if (row === undefined) return null;
    return {
      input: row.input,
      output: row.output,
      cacheRead: row.cacheRead,
      cacheWrite: row.cacheWrite,
      currency: row.currency,
    };
  };

  const monthCost = async (): Promise<number> => {
    const [r] = await db
      .select({ c: sql<string | null>`sum(${schema.llmUsage.cost})` })
      .from(schema.llmUsage)
      .where(gte(schema.llmUsage.at, monthStart()));
    return Number(r?.c ?? 0);
  };

  /** 80%/100% 알림은 달마다 한 번씩만 (T6.9) */
  const checkBudgetAlerts = async () => {
    const s = await settings();
    if (s.monthlyBudget === null || s.monthlyBudget <= 0) return;
    const ratio = (await monthCost()) / s.monthlyBudget;
    const month = monthStart().toISOString().slice(0, 7);
    for (const level of [100, 80] as const) {
      if (ratio * 100 < level) continue;
      const key = `budget.alert.${month}.${level}`;
      const res = await db
        .insert(schema.moduleKv)
        .values({ moduleId: LLM_MODULE_ID, key, value: true })
        .onConflictDoNothing()
        .returning({ key: schema.moduleKv.key });
      if (res.length === 0) break;
      await deps.notifications
        .notify({
          category: "llm.budget",
          title: level === 100 ? "LLM 월 예산을 다 썼습니다" : "LLM 월 예산의 80%를 썼습니다",
          body:
            level === 100 && s.blockOnBudget
              ? "자동 차단이 켜져 있어 이번 달 남은 기간 동안 LLM 호출을 막습니다."
              : `이번 달 사용액이 예산(${s.monthlyBudget} USD)의 ${Math.floor(ratio * 100)}%입니다.`,
          severity: level === 100 ? "error" : "warning",
          link: "/app/llm-settings?tab=usage",
          tag: `llm.budget.${month}`,
        })
        .catch(() => undefined);
      break;
    }
  };

  const guard = async () => {
    const s = await settings();
    if (!s.blockOnBudget || s.monthlyBudget === null) return;
    if ((await monthCost()) >= s.monthlyBudget)
      throw new AppError(ErrorCode.BudgetExceeded, "이번 달 LLM 예산을 넘어 호출을 막았습니다");
  };

  const record = async (
    meta: {
      providerRef: string;
      providerId: string;
      modelId: string;
      purpose: string;
      runId: string | null;
    },
    e: UsageEvent,
  ) => {
    const price = await priceOf(meta.providerId, meta.modelId);
    const cost = computeCost(e.usage, price);
    await db.insert(schema.llmUsage).values({
      providerRef: meta.providerRef,
      providerId: meta.providerId,
      modelId: meta.modelId,
      purpose: meta.purpose,
      runId: meta.runId,
      inputTokens: e.usage?.inputTokens ?? null,
      outputTokens: e.usage?.outputTokens ?? null,
      cacheReadTokens: e.usage?.cacheReadTokens ?? null,
      cacheWriteTokens: e.usage?.cacheWriteTokens ?? null,
      reasoningTokens: e.usage?.reasoningTokens ?? null,
      cost,
      currency: price?.currency ?? null,
      priceSnapshot: price,
      finishReason: e.finishReason,
      status: e.status,
    });
    if (cost !== null) await checkBudgetAlerts();
  };

  const buildModel = async (
    modelRef: string,
    purpose: string,
    runId: string | null,
  ): Promise<ResolvedModel> => {
    const m = await db.query.llmModels.findFirst({ where: eq(schema.llmModels.id, modelRef) });
    if (m === undefined)
      throw new AppError(ErrorCode.LlmNotConfigured, "설정된 모델을 찾을 수 없습니다");
    const p = await providerRow(m.providerRef);
    if (!p.enabled)
      throw new AppError(ErrorCode.LlmNotConfigured, `provider '${p.label}'가 꺼져 있습니다`);
    const v = await values(p);
    const meta = {
      providerRef: p.id,
      providerId: p.providerId,
      modelId: m.modelId,
      purpose,
      runId,
    };
    const onUsage = (e: UsageEvent) => {
      void record(meta, e).catch((err: unknown) =>
        logger.error({ err }, "llm usage record failed"),
      );
    };
    try {
      const model =
        factory === null
          ? createTrackedModel({
              providerId: p.providerId,
              values: v,
              modelId: m.modelId,
              onUsage,
              guard,
            })
          : factory({ providerId: p.providerId, values: v, modelId: m.modelId, onUsage, guard });
      return { model, providerId: p.providerId, modelId: m.modelId, modelRef };
    } catch (err) {
      throw new AppError(ErrorCode.LlmNotConfigured, errMessage(err));
    }
  };

  const service: LlmService = {
    settings,
    saveSettings: async (v) => {
      await deps.settings.save(LLM_MODULE_ID, v, {});
      return settings();
    },

    overview: async () => {
      const rows = await db
        .select()
        .from(schema.llmProviders)
        .orderBy(asc(schema.llmProviders.createdAt));
      const models = await db
        .select()
        .from(schema.llmModels)
        .orderBy(asc(schema.llmModels.modelId));
      const prices = await db
        .select({ providerId: schema.modelPrices.providerId, modelId: schema.modelPrices.modelId })
        .from(schema.modelPrices);
      const priced = new Set(prices.map((p) => `${p.providerId}\n${p.modelId}`));
      const providers: LlmProvider[] = [];
      for (const r of rows) {
        const keys = await secrets.listKeys(`${SECRET_PREFIX}${r.id}:`);
        const status = r.status === "ok" || r.status === "error" ? r.status : "unknown";
        providers.push({
          id: r.id,
          providerId: r.providerId,
          label: r.label,
          enabled: r.enabled,
          status,
          lastError: r.lastError,
          config: toConfig(r.config),
          secretsSet: keys.map((k) => k.slice(`${SECRET_PREFIX}${r.id}:`.length)),
          models: models
            .filter((m) => m.providerRef === r.id)
            .map((m): LlmModel => ({
              id: m.id,
              providerRef: m.providerRef,
              modelId: m.modelId,
              label: m.label,
              priced: priced.has(`${r.providerId}\n${m.modelId}`),
            })),
        });
      }
      return { registry: serializeRegistry(), providers, settings: await settings() };
    },

    createProvider: async ({ providerId, label, values: input }) => {
      let entry;
      try {
        entry = providerEntry(providerId);
      } catch (err) {
        throw new AppError(ErrorCode.ValidationFailed, errMessage(err));
      }
      let split;
      try {
        split = splitProviderValues(entry, input, { allowInternal: deps.allowInternalHosts ?? [] });
      } catch (err) {
        throw new AppError(ErrorCode.ValidationFailed, errMessage(err));
      }
      const missing = missingFields(entry, { ...split.config, ...split.secrets });
      if (missing.length > 0)
        throw new AppError(
          ErrorCode.ValidationFailed,
          `필수 설정이 비어 있습니다: ${missing.join(", ")}`,
        );
      const [row] = await db
        .insert(schema.llmProviders)
        .values({ providerId, label, config: split.config })
        .returning({ id: schema.llmProviders.id });
      if (row === undefined) throw new Error("provider insert failed");
      for (const [k, v] of Object.entries(split.secrets))
        await secrets.set(secretKey(row.id, k), v);
      return row.id;
    },

    updateProvider: async (id, input) => {
      const row = await providerRow(id);
      const set: Partial<typeof schema.llmProviders.$inferInsert> = {};
      if (input.label !== undefined) set.label = input.label;
      if (input.enabled !== undefined) set.enabled = input.enabled;
      if (input.values !== undefined) {
        const entry = providerEntry(row.providerId);
        let split;
        try {
          split = splitProviderValues(entry, input.values, {
            allowInternal: deps.allowInternalHosts ?? [],
          });
        } catch (err) {
          throw new AppError(ErrorCode.ValidationFailed, errMessage(err));
        }
        // 평문 설정은 보낸 값으로 바꾼다 (빈 값은 지움). 시크릿은 보낸 것만 바꾼다
        set.config = split.config;
        for (const [k, v] of Object.entries(split.secrets)) await secrets.set(secretKey(id, k), v);
        set.status = "unknown";
        set.lastError = null;
      }
      await db
        .update(schema.llmProviders)
        .set({ ...set, updatedAt: sql`now()` })
        .where(eq(schema.llmProviders.id, id));
    },

    deleteProvider: async (id) => {
      await providerRow(id);
      for (const k of await secrets.listKeys(`${SECRET_PREFIX}${id}:`)) await secrets.delete(k);
      await db.delete(schema.llmProviders).where(eq(schema.llmProviders.id, id));
      // 지운 모델을 가리키는 기본값을 정리한다
      const s = await settings();
      const live = new Set(
        (await db.select({ id: schema.llmModels.id }).from(schema.llmModels)).map((m) => m.id),
      );
      const defaults = Object.fromEntries(
        Object.entries(s.defaults).filter(([, v]) => live.has(v)),
      );
      await service.saveSettings({ ...s, defaults });
    },

    testProvider: async (id) => {
      const row = await providerRow(id);
      const entry = providerEntry(row.providerId);
      let result: { ok: boolean; message: string };
      try {
        const v = await values(row);
        const missing = missingFields(entry, v);
        if (missing.length > 0)
          throw new ProviderConfigError(`필수 설정이 비어 있습니다: ${missing.join(", ")}`);
        if (entry.listModels.type !== "manual") {
          const ids = await listProviderModels(entry, v, fetchFn, AbortSignal.timeout(15_000));
          result = { ok: true, message: `연결됨: 모델 ${ids.length}개` };
        } else {
          const m = await db.query.llmModels.findFirst({
            where: eq(schema.llmModels.providerRef, id),
          });
          if (m === undefined)
            throw new ProviderConfigError(
              "이 provider는 목록 조회가 없어 모델을 하나 등록한 뒤 테스트하세요",
            );
          const built = await buildModel(m.id, "test", null);
          await generateText({
            model: built.model,
            prompt: "Reply with OK.",
            maxOutputTokens: 8,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(30_000),
          });
          result = { ok: true, message: `연결됨: ${m.modelId} 응답 확인` };
        }
      } catch (err) {
        result = { ok: false, message: errMessage(err) };
      }
      await db
        .update(schema.llmProviders)
        .set({
          status: result.ok ? "ok" : "error",
          lastError: result.ok ? null : result.message,
          updatedAt: sql`now()`,
        })
        .where(eq(schema.llmProviders.id, id));
      return result;
    },

    listRemoteModels: async (id) => {
      const row = await providerRow(id);
      try {
        return await listProviderModels(
          providerEntry(row.providerId),
          await values(row),
          fetchFn,
          AbortSignal.timeout(15_000),
        );
      } catch (err) {
        throw new AppError(ErrorCode.BadRequest, errMessage(err));
      }
    },

    addModels: async (providerRef, models) => {
      await providerRow(providerRef);
      if (models.length === 0) return;
      await db
        .insert(schema.llmModels)
        .values(models.map((m) => ({ providerRef, modelId: m.modelId, label: m.label ?? null })))
        .onConflictDoNothing();
    },

    deleteModel: async (id) => {
      const res = await db
        .delete(schema.llmModels)
        .where(eq(schema.llmModels.id, id))
        .returning({ id: schema.llmModels.id });
      if (res.length === 0) throw new AppError(ErrorCode.NotFound, "모델을 찾을 수 없습니다");
      const s = await settings();
      const defaults = Object.fromEntries(Object.entries(s.defaults).filter(([, v]) => v !== id));
      await service.saveSettings({ ...s, defaults });
    },

    prices: async () => {
      const rows = await db
        .select()
        .from(schema.modelPrices)
        .orderBy(asc(schema.modelPrices.providerId), asc(schema.modelPrices.modelId));
      return rows.map((r) => ({
        id: r.id,
        providerId: r.providerId,
        modelId: r.modelId,
        input: r.input,
        output: r.output,
        cacheRead: r.cacheRead,
        cacheWrite: r.cacheWrite,
        currency: r.currency,
        source: r.source === "snapshot" ? "snapshot" : "user",
      }));
    },

    upsertPrice: async (p) => {
      const v = {
        input: p.input,
        output: p.output,
        cacheRead: p.cacheRead,
        cacheWrite: p.cacheWrite,
        currency: p.currency,
        source: "user",
      };
      await db
        .insert(schema.modelPrices)
        .values({ providerId: p.providerId, modelId: p.modelId, ...v })
        .onConflictDoUpdate({
          target: [schema.modelPrices.providerId, schema.modelPrices.modelId],
          set: { ...v, updatedAt: sql`now()` },
        });
    },

    deletePrice: async (id) => {
      await db.delete(schema.modelPrices).where(eq(schema.modelPrices.id, id));
    },

    seedPrices: async () => {
      if (PRICE_SNAPSHOT.length === 0) return 0;
      const res = await db
        .insert(schema.modelPrices)
        .values(PRICE_SNAPSHOT.map((p) => ({ ...p, source: "snapshot" })))
        .onConflictDoNothing()
        .returning({ id: schema.modelPrices.id });
      return res.length;
    },

    getModel: async (purpose, opts = {}) => {
      const s = await settings();
      const ref = s.defaults[purpose] ?? s.defaults.agent;
      if (ref === undefined)
        throw new AppError(
          ErrorCode.LlmNotConfigured,
          `'${LLM_PURPOSE_LABELS[purpose]}' 용도의 모델이 설정되지 않았습니다. LLM 설정에서 모델을 고르세요`,
        );
      return buildModel(ref, opts.feature ?? purpose, opts.runId ?? null);
    },

    available: async (purpose) => {
      const s = await settings();
      return (s.defaults[purpose] ?? s.defaults.agent) !== undefined;
    },

    usageSummary: async (range, tz) => {
      const now = new Date();
      const days = range === "day" ? 1 : range === "week" ? 7 : 30;
      const from = new Date(now.getTime() - days * 86_400_000);
      const where = gte(schema.llmUsage.at, from);
      const cols = {
        calls: sql<number>`count(*)::int`,
        input: sql<number>`coalesce(sum(${schema.llmUsage.inputTokens}),0)::bigint`,
        output: sql<number>`coalesce(sum(${schema.llmUsage.outputTokens}),0)::bigint`,
        cost: sql<string>`coalesce(sum(${schema.llmUsage.cost}),0)`,
        unpriced: sql<number>`count(*) filter (where ${schema.llmUsage.cost} is null)::int`,
      };
      const [total] = await db.select(cols).from(schema.llmUsage).where(where);
      const byModel = await db
        .select({ p: schema.llmUsage.providerId, m: schema.llmUsage.modelId, ...cols })
        .from(schema.llmUsage)
        .where(where)
        .groupBy(schema.llmUsage.providerId, schema.llmUsage.modelId)
        .orderBy(desc(cols.cost));
      const byPurpose = await db
        .select({ k: schema.llmUsage.purpose, ...cols })
        .from(schema.llmUsage)
        .where(where)
        .groupBy(schema.llmUsage.purpose)
        .orderBy(desc(cols.cost));
      const byRun = await db
        .select({
          k: schema.llmUsage.runId,
          title: sql<string | null>`max(${schema.agentRuns.title})`,
          ...cols,
        })
        .from(schema.llmUsage)
        .leftJoin(schema.agentRuns, eq(schema.agentRuns.id, schema.llmUsage.runId))
        .where(and(where, sql`${schema.llmUsage.runId} is not null`))
        .groupBy(schema.llmUsage.runId)
        .orderBy(desc(cols.cost))
        .limit(20);
      const bucket = range === "day" ? "hour" : "day";
      const series = await db
        .select({
          t: sql<string>`to_char(date_trunc(${bucket}, ${schema.llmUsage.at} at time zone ${tz}), 'YYYY-MM-DD"T"HH24:MI')`,
          cost: cols.cost,
          calls: cols.calls,
          tokens: sql<string>`coalesce(sum(coalesce(${schema.llmUsage.inputTokens},0) + coalesce(${schema.llmUsage.outputTokens},0)),0)::bigint`,
        })
        .from(schema.llmUsage)
        .where(where)
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const s = await settings();
      const mc = await monthCost();
      const empty = { calls: 0, input: 0, output: 0, cost: "0", unpriced: 0 };
      return {
        range,
        from: from.toISOString(),
        to: now.toISOString(),
        currency: "USD",
        total: group("total", "전체", total ?? empty),
        byModel: byModel.map((r) => group(`${r.p}/${r.m}`, `${r.m} (${r.p})`, r)),
        byPurpose: byPurpose.map((r) => group(r.k, purposeLabel(r.k), r)),
        byRun: byRun.map((r) => group(r.k ?? "", r.title ?? (r.k ?? "").slice(0, 8), r)),
        series: series.map((r) => ({
          t: r.t,
          cost: Number(r.cost),
          calls: r.calls,
          tokens: Number(r.tokens),
        })),
        budget: {
          monthlyBudget: s.monthlyBudget,
          monthCost: mc,
          ratio: s.monthlyBudget === null || s.monthlyBudget === 0 ? null : mc / s.monthlyBudget,
          blocked: s.blockOnBudget && s.monthlyBudget !== null && mc >= s.monthlyBudget,
        },
      };
    },

    setModelFactory: (f) => {
      factory = f;
    },
  };
  return service;
}

export const providerCreateSchema = z.object({
  providerId: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(100),
  values: z.record(z.string().max(64), z.string().max(32_768)).default({}),
});
