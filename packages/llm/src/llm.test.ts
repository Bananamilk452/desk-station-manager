import { generateText, streamText } from "ai";
import { describe, expect, it } from "vitest";
import { listProviderModels } from "./models.ts";
import {
  missingFields,
  PROVIDERS,
  ProviderConfigError,
  providerEntry,
  splitProviderValues,
} from "./registry.ts";
import { convertArrayToReadableStream, MockLanguageModelV4, wrapTestModel } from "./testing.ts";
import { checkExternalUrl } from "./url.ts";
import { computeCost, normalizeUsage, type UsageEvent } from "./usage.ts";

const usage = {
  inputTokens: { total: 1000, noCache: 600, cacheRead: 300, cacheWrite: 100 },
  outputTokens: { total: 500, text: 400, reasoning: 100 },
};
const finish = { unified: "stop" as const, raw: "stop" };

describe("usage 정규화와 비용 (T6.6, T6.7)", () => {
  it("V4 usage를 정규화한다", () => {
    expect(normalizeUsage(usage)).toEqual({
      inputTokens: 1000,
      uncachedInputTokens: 600,
      cacheReadTokens: 300,
      cacheWriteTokens: 100,
      outputTokens: 500,
      reasoningTokens: 100,
    });
  });

  it("noCache가 없으면 total에서 캐시를 뺀다, 모르는 값은 null", () => {
    const n = normalizeUsage({
      inputTokens: { total: 100, noCache: undefined, cacheRead: 30, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    });
    expect(n.uncachedInputTokens).toBe(70);
    expect(n.outputTokens).toBeNull();
    expect(n.cacheWriteTokens).toBeNull();
  });

  it("비용: 캐시 단가가 없으면 입력 단가, 단가가 없으면 null (0이 아님)", () => {
    const n = normalizeUsage(usage);
    expect(
      computeCost(n, { input: 2, output: 10, cacheRead: 0.5, cacheWrite: null, currency: "USD" }),
    ).toBeCloseTo((600 * 2 + 300 * 0.5 + 100 * 2 + 500 * 10) / 1e6, 12);
    expect(computeCost(n, null)).toBeNull();
    expect(
      computeCost(null, {
        input: 1,
        output: 1,
        cacheRead: null,
        cacheWrite: null,
        currency: "USD",
      }),
    ).toBeNull();
    expect(
      computeCost(
        { ...n, outputTokens: null },
        { input: 1, output: 1, cacheRead: null, cacheWrite: null, currency: "USD" },
      ),
    ).toBeNull();
  });
});

describe("사용량 미들웨어 (T6.4, T6.6)", () => {
  it("generateText: 성공 호출을 한 번 기록한다", async () => {
    const events: UsageEvent[] = [];
    const model = wrapTestModel(
      new MockLanguageModelV4({
        doGenerate: {
          content: [{ type: "text", text: "안녕" }],
          finishReason: finish,
          usage,
          warnings: [],
        },
      }),
      (e) => events.push(e),
    );
    const r = await generateText({ model, prompt: "hi" });
    expect(r.text).toBe("안녕");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "ok",
      finishReason: "stop",
      usage: { outputTokens: 500 },
    });
  });

  it("generateText: 예외도 error로 기록한다", async () => {
    const events: UsageEvent[] = [];
    const model = wrapTestModel(
      new MockLanguageModelV4({
        doGenerate: () => Promise.reject(new Error("boom")),
      }),
      (e) => events.push(e),
    );
    await expect(generateText({ model, prompt: "hi", maxRetries: 0 })).rejects.toThrow("boom");
    expect(events).toEqual([{ usage: null, status: "error", finishReason: null }]);
  });

  it("streamText: finish 파트의 usage를 기록한다", async () => {
    const events: UsageEvent[] = [];
    const model = wrapTestModel(
      new MockLanguageModelV4({
        doStream: {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "안" },
            { type: "text-delta", id: "t", delta: "녕" },
            { type: "text-end", id: "t" },
            { type: "finish", finishReason: finish, usage },
          ]),
        },
      }),
      (e) => events.push(e),
    );
    const r = streamText({ model, prompt: "hi" });
    expect(await r.text).toBe("안녕");
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("ok");
    expect(events[0]?.usage?.inputTokens).toBe(1000);
  });

  it("streamText: 중간에 끊기면 aborted로 기록한다 (부분 사용량)", async () => {
    const events: UsageEvent[] = [];
    const ac = new AbortController();
    const model = wrapTestModel(
      new MockLanguageModelV4({
        doStream: {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: "stream-start", warnings: [] });
              c.enqueue({ type: "text-start", id: "t" });
              c.enqueue({ type: "text-delta", id: "t", delta: "부분" });
              // finish 없이 멈춘다
            },
          }),
        },
      }),
      (e) => events.push(e),
    );
    const r = streamText({ model, prompt: "hi", abortSignal: ac.signal });
    for await (const p of r.stream) {
      if (p.type === "text-delta") ac.abort();
    }
    await new Promise((res) => setTimeout(res, 20));
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("aborted");
  });

  it("guard가 던지면 provider를 부르지 않는다 (예산 차단, T6.9)", async () => {
    const events: UsageEvent[] = [];
    const mock = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: "x" }],
        finishReason: finish,
        usage,
        warnings: [],
      },
    });
    const model = wrapTestModel(
      mock,
      (e) => events.push(e),
      () => Promise.reject(new Error("budget")),
    );
    await expect(generateText({ model, prompt: "hi", maxRetries: 0 })).rejects.toThrow("budget");
    expect(mock.doGenerateCalls).toHaveLength(0);
    expect(events).toHaveLength(0);
  });
});

describe("레지스트리 (T6.1~T6.3)", () => {
  it("공식/커뮤니티/호환 provider가 등록되어 있고 id가 겹치지 않는다", () => {
    const ids = PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["openai", "anthropic", "google", "openai-compatible", "ollama", "openrouter"])
      expect(ids).toContain(id);
  });

  it("API 키가 없으면 모델을 만들지 않는다 (환경변수 대체 차단)", () => {
    process.env["OPENAI_API_KEY"] = "sk-env-should-not-be-used";
    try {
      expect(() => providerEntry("openai").create({})("gpt-5")).toThrow(ProviderConfigError);
    } finally {
      delete process.env["OPENAI_API_KEY"];
    }
  });

  it("값을 평문/시크릿으로 나누고 URL·헤더를 검사한다", () => {
    const e = providerEntry("openai-compatible");
    const r = splitProviderValues(e, {
      baseURL: "http://192.168.0.5:11434/v1",
      apiKey: "secret-key",
      headers: '{"X-Team":"abc"}',
    });
    expect(r.config).toEqual({ baseURL: "http://192.168.0.5:11434/v1" });
    expect(r.secrets).toEqual({ apiKey: "secret-key", headers: '{"X-Team":"abc"}' });
    expect(() => splitProviderValues(e, { baseURL: "http://example.com/v1" })).toThrow(/https/);
    expect(() => splitProviderValues(e, { baseURL: "http://postgres:5432" })).toThrow(/내부/);
    expect(() =>
      splitProviderValues(e, { baseURL: "https://x.com", headers: '{"a\\nb":"x"}' }),
    ).toThrow(/헤더/);
    expect(() => splitProviderValues(e, { baseURL: "https://x.com", nope: "1" })).toThrow(
      /알 수 없는/,
    );
    expect(missingFields(e, {})).toEqual(["baseURL"]);
  });

  it("OpenAI 호환 모델을 만든다 (apiKey 생략 가능)", () => {
    const m = providerEntry("openai-compatible").create({ baseURL: "http://localhost:1234/v1" })(
      "llama3",
    );
    expect(m.modelId).toBe("llama3");
  });
});

describe("URL 검사 (ADR 031, 034)", () => {
  it.each([
    ["https://api.openai.com/v1", true],
    ["http://localhost:11434", true],
    ["http://10.0.0.3/v1", true],
    ["http://host.docker.internal:11434/api", true],
    ["http://example.com", false],
    ["ftp://example.com", false],
    ["https://user:pw@example.com", false],
    ["http://meilisearch:7700", false],
    ["https://hindsight", false],
    ["not a url", false],
  ])("%s → %s", (u, ok) => {
    expect(checkExternalUrl(u).ok).toBe(ok);
  });
});

const unauthorizedFetch = () =>
  Promise.resolve(new Response("secret-body sk-123", { status: 401 }));
const ollamaFetch = (url: string) => {
  expect(url).toBe("http://localhost:11434/api/tags");
  return Promise.resolve(Response.json({ models: [{ name: "qwen3:8b" }] }));
};

describe("모델 목록 조회 (T6.11)", () => {
  it("OpenAI 형식: Bearer로 /models를 부르고 정렬해 돌려준다", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const fetchFn = (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
      return Promise.resolve(Response.json({ data: [{ id: "b" }, { id: "a" }, { id: "a" }] }));
    };
    const ids = await listProviderModels(providerEntry("openai"), { apiKey: "k" }, fetchFn);
    expect(ids).toEqual(["a", "b"]);
    expect(calls[0]).toEqual({ url: "https://api.openai.com/v1/models", auth: "Bearer k" });
  });

  it("401은 키 확인 안내, 응답 본문은 메시지에 넣지 않는다", async () => {
    await expect(
      listProviderModels(providerEntry("openai"), { apiKey: "k" }, unauthorizedFetch),
    ).rejects.toThrow(/인증 실패 \(401\)/);
    await expect(
      listProviderModels(providerEntry("openai"), { apiKey: "k" }, unauthorizedFetch).catch(
        (e: unknown) => String(e),
      ),
    ).resolves.not.toContain("secret-body");
  });

  it("Ollama /api/tags", async () => {
    expect(
      await listProviderModels(
        providerEntry("ollama"),
        { baseURL: "http://localhost:11434/api" },
        ollamaFetch,
      ),
    ).toEqual(["qwen3:8b"]);
  });
});
