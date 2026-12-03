import { z } from "zod";

// llm 코어 API 형식 (서버 ↔ llm-settings 앱, ADR 034)

export const LLM_PURPOSE_IDS = ["agent", "fast", "summary", "memory"] as const;
export const llmPurposeSchema = z.enum(LLM_PURPOSE_IDS);
export type LlmPurposeId = z.infer<typeof llmPurposeSchema>;

export const LLM_PURPOSE_LABELS: Record<LlmPurposeId, string> = {
  agent: "에이전트",
  fast: "빠른 작업",
  summary: "요약",
  memory: "메모리(Hindsight)",
};

export const providerFieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  secret: z.boolean(),
  required: z.boolean(),
  kind: z.enum(["text", "url", "headers", "multiline"]),
  placeholder: z.string().optional(),
  help: z.string().optional(),
});

export const registryEntrySchema = z.object({
  id: z.string(),
  label: z.string(),
  package: z.string(),
  kind: z.enum(["official", "community", "compatible"]),
  fields: z.array(providerFieldSchema),
  canListModels: z.boolean(),
  docs: z.string(),
});
export type RegistryEntry = z.infer<typeof registryEntrySchema>;

export const llmModelSchema = z.object({
  id: z.uuid(),
  providerRef: z.uuid(),
  modelId: z.string(),
  label: z.string().nullable(),
  /** 단가가 설정되어 있는가 */
  priced: z.boolean(),
});
export type LlmModel = z.infer<typeof llmModelSchema>;

export const llmProviderSchema = z.object({
  id: z.uuid(),
  providerId: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  status: z.enum(["ok", "error", "unknown"]),
  lastError: z.string().nullable(),
  /** 평문 설정 값 */
  config: z.record(z.string(), z.string()),
  /** 저장된 시크릿 필드 이름 (값은 주지 않는다) */
  secretsSet: z.array(z.string()),
  models: z.array(llmModelSchema),
});
export type LlmProvider = z.infer<typeof llmProviderSchema>;

export const modelPriceSchema = z.object({
  id: z.uuid(),
  providerId: z.string(),
  modelId: z.string(),
  input: z.number(),
  output: z.number(),
  cacheRead: z.number().nullable(),
  cacheWrite: z.number().nullable(),
  currency: z.string(),
  source: z.enum(["snapshot", "user"]),
});
export type ModelPriceItem = z.infer<typeof modelPriceSchema>;

export const priceInputSchema = z.object({
  providerId: z.string().min(1).max(64),
  modelId: z.string().min(1).max(256),
  input: z.number().min(0).max(100_000),
  output: z.number().min(0).max(100_000),
  cacheRead: z.number().min(0).max(100_000).nullable().default(null),
  cacheWrite: z.number().min(0).max(100_000).nullable().default(null),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default("USD"),
});

export const llmSettingsSchema = z.object({
  /** 용도 → llm_models.id */
  defaults: z.partialRecord(llmPurposeSchema, z.uuid()).default({}),
  /** 월 예산 (USD). null이면 없음 */
  monthlyBudget: z.number().min(0).max(1_000_000).nullable().default(null),
  /** 100%가 되면 호출을 막는다 */
  blockOnBudget: z.boolean().default(false),
});
export type LlmSettings = z.infer<typeof llmSettingsSchema>;

export const usageGroupSchema = z.object({
  key: z.string(),
  label: z.string(),
  calls: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  /** 단가가 있는 호출의 비용 합계 */
  cost: z.number(),
  /** 단가 미설정 호출 수 */
  unpricedCalls: z.number(),
});
export type UsageGroup = z.infer<typeof usageGroupSchema>;

export const usageSummarySchema = z.object({
  range: z.enum(["day", "week", "month"]),
  from: z.string(),
  to: z.string(),
  currency: z.string(),
  total: usageGroupSchema,
  byModel: z.array(usageGroupSchema),
  byPurpose: z.array(usageGroupSchema),
  byRun: z.array(usageGroupSchema),
  /** 날짜(또는 시간)별 추이 */
  series: z.array(
    z.object({ t: z.string(), cost: z.number(), calls: z.number(), tokens: z.number() }),
  ),
  budget: z.object({
    monthlyBudget: z.number().nullable(),
    monthCost: z.number(),
    ratio: z.number().nullable(),
    blocked: z.boolean(),
  }),
});
export type UsageSummary = z.infer<typeof usageSummarySchema>;

export const llmOverviewSchema = z.object({
  registry: z.array(registryEntrySchema),
  providers: z.array(llmProviderSchema),
  settings: llmSettingsSchema,
});
export type LlmOverview = z.infer<typeof llmOverviewSchema>;
