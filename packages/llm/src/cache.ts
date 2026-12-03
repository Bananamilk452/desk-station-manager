import type { LanguageModelV4Middleware, LanguageModelV4Prompt } from "@ai-sdk/provider";

// 프롬프트 캐시 (ADR 034 보완).
// OpenAI, DeepSeek, Gemini, xAI 등은 같은 앞부분(prefix)을 자동으로 캐시한다. 호출하는 쪽은 앞부분을 바꾸지 않으면 된다
// (에이전트는 시스템 프롬프트를 고정하고, 시각/메모리는 사용자 메시지에 넣는다).
// Anthropic 계열(직접, Bedrock, Vertex)은 명시적 중단점이 필요하다. 마지막 system 메시지와 마지막 메시지에 단다
// (최대 4개 중 2개). 다른 provider는 자기 이름의 providerOptions만 읽으므로 영향이 없다.

const EPHEMERAL = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;

export function withCacheBreakpoints(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  const lastSystem = prompt.findLastIndex((m) => m.role === "system");
  const last = prompt.length - 1;
  return prompt.map((m, i) =>
    i === lastSystem || i === last
      ? { ...m, providerOptions: { ...m.providerOptions, ...EPHEMERAL } }
      : m,
  );
}

export function promptCacheMiddleware(): LanguageModelV4Middleware {
  return {
    specificationVersion: "v4",
    transformParams: async ({ params }) => ({
      ...params,
      prompt: withCacheBreakpoints(params.prompt),
    }),
  };
}
