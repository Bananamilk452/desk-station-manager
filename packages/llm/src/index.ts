// 레포의 모든 LLM 호출은 이 패키지를 거친다 (SPEC 7.9, ADR 034).
// AI SDK provider와 벤더 SDK의 import는 이 패키지 안에서만 허용된다 (.oxlintrc.json no-restricted-imports).
// gateway/모듈은 provider 대신 이 패키지가 만든 모델 객체와 아래에서 다시 내보내는 AI SDK 함수만 쓴다.
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { wrapLanguageModel } from "ai";
import { promptCacheMiddleware } from "./cache.ts";
import { providerEntry, type ProviderValues } from "./registry.ts";
import { guardMiddleware, usageMiddleware, type UsageEvent } from "./usage.ts";

export const LLM_PACKAGE_NAME = "@desk/llm";

export * from "./cache.ts";
export * from "./registry.ts";
export * from "./usage.ts";
export * from "./url.ts";
export { listProviderModels, type FetchFn } from "./models.ts";

export type { LanguageModelV4 as LanguageModel };
export {
  generateText,
  isStepCount,
  jsonSchema,
  modelMessageSchema,
  Output,
  streamText,
  tool,
  type ModelMessage,
  type StreamTextResult,
  type ToolApprovalResponse,
  type ToolSet,
} from "ai";

/** 용도 (`getModel(purpose)`). 설정에 없는 용도는 `agent` 기본 모델로 대체한다 */
export const LLM_PURPOSES = ["agent", "fast", "summary", "memory"] as const;
export type LlmPurpose = (typeof LLM_PURPOSES)[number];

export interface TrackedModelOptions {
  providerId: string;
  values: ProviderValues;
  modelId: string;
  /** 호출마다 (스텝마다) 한 번 */
  onUsage: (e: UsageEvent) => void;
  /** 호출 전에 확인 (예산 차단). 던지면 호출하지 않는다 */
  guard?: () => Promise<void>;
}

/** provider 모델 + 예산 확인 + 사용량 기록 미들웨어 (T6.4). 미들웨어는 빠지지 않는다 */
export function createTrackedModel(opts: TrackedModelOptions): LanguageModelV4 {
  const base = providerEntry(opts.providerId).create(opts.values)(opts.modelId);
  return wrapLanguageModel({
    model: base,
    middleware: [
      ...(opts.guard === undefined ? [] : [guardMiddleware(opts.guard)]),
      usageMiddleware(opts.onUsage),
      promptCacheMiddleware(),
    ],
  });
}
