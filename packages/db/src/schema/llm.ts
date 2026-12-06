import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// llm 코어 (SPEC 7.9, T6.5, ADR 034). API 키와 커스텀 헤더 값은 여기 두지 않고 `secrets`에
// `llm.provider:<id>:<field>`로 암호화해 둔다.

/** 사용자가 연결한 provider. `providerId`는 레지스트리 키 (`openai`, `openai-compatible` 등) */
export const llmProviders = pgTable("llm_providers", {
  id: uuid("id").primaryKey().defaultRandom(),
  providerId: text("provider_id").notNull(),
  label: text("label").notNull(),
  /** 시크릿이 아닌 설정 (baseURL, 지역, 헤더 이름 목록 등) */
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  /** `ok` | `error` | `unknown` (마지막 연결 테스트) */
  status: text("status").notNull().default("unknown"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 사용할 모델 (수동 등록 또는 목록 조회) */
export const llmModels = pgTable(
  "llm_models",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    providerRef: uuid("provider_ref")
      .notNull()
      .references(() => llmProviders.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    label: text("label"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("llm_models_provider_model_uq").on(t.providerRef, t.modelId)],
);

/**
 * 모델 단가 (100만 토큰당). `providerId`는 레지스트리 키라 같은 provider를 여러 번 연결해도 단가는 하나다.
 * 단가가 없는 모델은 행이 없고, 비용은 null("단가 미설정")로 둔다 (T6.7).
 */
export const modelPrices = pgTable(
  "model_prices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    input: numeric("input", { mode: "number" }).notNull(),
    output: numeric("output", { mode: "number" }).notNull(),
    cacheRead: numeric("cache_read", { mode: "number" }),
    cacheWrite: numeric("cache_write", { mode: "number" }),
    currency: text("currency").notNull().default("USD"),
    /** `snapshot`(초기값) | `user`(사용자 수정) */
    source: text("source").notNull().default("user"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("model_prices_provider_model_uq").on(t.providerId, t.modelId)],
);

export interface PriceSnapshot {
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  currency: string;
}

/** 호출별 사용량 (T6.6). 스트리밍 중단/실패한 호출의 부분 사용량도 남긴다 */
export const llmUsage = pgTable(
  "llm_usage",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    providerRef: uuid("provider_ref"),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    /** 용도 (`agent`, `fast`, `summary`, `memory`, `test` 등) */
    purpose: text("purpose").notNull(),
    runId: uuid("run_id"),
    /** provider가 주지 않은 값은 null (0으로 만들지 않는다) */
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    /** 단가가 없으면 null ("단가 미설정") */
    cost: numeric("cost", { mode: "number" }),
    currency: text("currency"),
    /** 호출 당시 단가 */
    priceSnapshot: jsonb("price_snapshot").$type<PriceSnapshot>(),
    /** `stop` | `tool-calls` | `length` 등 */
    finishReason: text("finish_reason"),
    /** `ok` | `aborted` | `error` */
    status: text("status").notNull().default("ok"),
  },
  // 월 비용 합계(호출마다 예산 확인)를 인덱스만으로 계산하도록 cost를 포함한다
  (t) => [index("llm_usage_at_cost_idx").on(t.at, t.cost), index("llm_usage_run_idx").on(t.runId)],
);
