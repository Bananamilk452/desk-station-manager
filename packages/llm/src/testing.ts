// 테스트 전용: 가짜 모델에도 운영과 같은 미들웨어를 끼운다.
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { wrapLanguageModel } from "ai";
import { promptCacheMiddleware } from "./cache.ts";
import { guardMiddleware, usageMiddleware, type UsageEvent } from "./usage.ts";

export { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
export type { LanguageModelV4StreamPart } from "@ai-sdk/provider";

export function wrapTestModel(
  model: LanguageModelV4,
  onUsage: (e: UsageEvent) => void,
  guard?: () => Promise<void>,
): LanguageModelV4 {
  return wrapLanguageModel({
    model,
    middleware: [
      ...(guard === undefined ? [] : [guardMiddleware(guard)]),
      usageMiddleware(onUsage),
      promptCacheMiddleware(),
    ],
  });
}
