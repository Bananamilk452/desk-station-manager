import type {
  LanguageModelV4Middleware,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";

// 사용량 정규화와 비용 계산 (T6.6, T6.7, ADR 034).

export interface NormalizedUsage {
  /** 캐시 포함 전체 입력 */
  inputTokens: number | null;
  /** 캐시가 아닌 입력 */
  uncachedInputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** 추론 포함 전체 출력 */
  outputTokens: number | null;
  reasoningTokens: number | null;
}

export interface ModelPrice {
  /** 100만 토큰당 */
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  currency: string;
}

export type CallStatus = "ok" | "error" | "aborted";

export interface UsageEvent {
  usage: NormalizedUsage | null;
  status: CallStatus;
  finishReason: string | null;
}

const num = (v: number | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

export function normalizeUsage(u: LanguageModelV4Usage): NormalizedUsage {
  const total = num(u.inputTokens.total);
  const cacheRead = num(u.inputTokens.cacheRead);
  const cacheWrite = num(u.inputTokens.cacheWrite);
  const noCache = num(u.inputTokens.noCache);
  return {
    inputTokens: total,
    uncachedInputTokens:
      noCache ??
      (total === null ? null : Math.max(0, total - (cacheRead ?? 0) - (cacheWrite ?? 0))),
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    outputTokens: num(u.outputTokens.total),
    reasoningTokens: num(u.outputTokens.reasoning),
  };
}

/**
 * 비용 (단가 통화 단위). 단가가 없거나 토큰 수를 모르면 null — 0으로 가정하지 않는다 (T6.7).
 * 캐시 단가가 비어 있으면 입력 단가로 계산한다(과소 계산 방지). 추론 토큰은 출력에 포함되어 있다.
 */
export function computeCost(u: NormalizedUsage | null, price: ModelPrice | null): number | null {
  if (u === null || price === null) return null;
  if (u.outputTokens === null || u.uncachedInputTokens === null) return null;
  const cost =
    u.uncachedInputTokens * price.input +
    (u.cacheReadTokens ?? 0) * (price.cacheRead ?? price.input) +
    (u.cacheWriteTokens ?? 0) * (price.cacheWrite ?? price.input) +
    u.outputTokens * price.output;
  return Math.round((cost / 1_000_000) * 1e9) / 1e9;
}

/**
 * 사용량 기록 미들웨어 (T6.4, T6.6). 모델 호출(스텝)마다 정확히 한 번 `onUsage`를 부른다.
 * 스트림이 finish 없이 끝나거나 취소되면 `aborted`, 예외면 `error`로 기록한다 (부분 사용량 포함).
 */
export function usageMiddleware(onUsage: (e: UsageEvent) => void): LanguageModelV4Middleware {
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate }) => {
      try {
        const res = await doGenerate();
        onUsage({
          usage: normalizeUsage(res.usage),
          status: "ok",
          finishReason: res.finishReason.unified,
        });
        return res;
      } catch (err) {
        onUsage({ usage: null, status: isAbort(err) ? "aborted" : "error", finishReason: null });
        throw err;
      }
    },
    wrapStream: async ({ doStream }) => {
      let res: Awaited<ReturnType<typeof doStream>>;
      try {
        res = await doStream();
      } catch (err) {
        onUsage({ usage: null, status: isAbort(err) ? "aborted" : "error", finishReason: null });
        throw err;
      }
      const { stream, ...rest } = res;
      const reader = stream.getReader();
      let usage: NormalizedUsage | null = null;
      let finishReason: string | null = null;
      let sawError = false;
      let recorded = false;
      const done = (status: CallStatus) => {
        if (recorded) return;
        recorded = true;
        onUsage({ usage, status, finishReason });
      };
      return {
        ...rest,
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          async pull(controller) {
            try {
              const r = await reader.read();
              if (r.done) {
                done(finishReason === null ? "aborted" : sawError ? "error" : "ok");
                controller.close();
                return;
              }
              const part = r.value;
              if (part.type === "finish") {
                usage = normalizeUsage(part.usage);
                finishReason = part.finishReason.unified;
              } else if (part.type === "error") {
                sawError = true;
              }
              controller.enqueue(part);
            } catch (err) {
              done(isAbort(err) ? "aborted" : "error");
              controller.error(err);
            }
          },
          async cancel(reason) {
            done("aborted");
            await reader.cancel(reason);
          },
        }),
      };
    },
  };
}

/** 호출 전에 실행을 막는 미들웨어 (예산 차단, T6.9) */
export function guardMiddleware(check: () => Promise<void>): LanguageModelV4Middleware {
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate }) => {
      await check();
      return doGenerate();
    },
    wrapStream: async ({ doStream }) => {
      await check();
      return doStream();
    },
  };
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}
