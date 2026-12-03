import {
  convertArrayToReadableStream,
  MockLanguageModelV4,
  wrapTestModel,
} from "@desk/llm/testing";
import { AppError, ErrorCode } from "@desk/shared";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { bearerMatches } from "../core/internal-token.ts";
import { createLlmProxy } from "./proxy.ts";
import type { LlmService } from "./service.ts";

// T6.48 🔒 내부 LLM 프록시: 토큰, 요청 검증, 구조화 출력, 예산 차단(429)

const TOKEN = "proxy-token-0123456789abcdef";
const usage = {
  inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

function fakeLlm(opts: { text?: string; fail?: AppError } = {}) {
  const calls: unknown[] = [];
  const purposes: string[] = [];
  const mock = new MockLanguageModelV4({
    doGenerate: (o) => {
      calls.push(o);
      return Promise.resolve({
        content: [{ type: "text", text: opts.text ?? "ok" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage,
        warnings: [],
      });
    },
    doStream: { stream: convertArrayToReadableStream([]) },
  });
  const llm = {
    getModel: (purpose: string) => {
      purposes.push(purpose);
      if (opts.fail !== undefined) return Promise.reject(opts.fail);
      return Promise.resolve({
        model: wrapTestModel(mock, () => undefined),
        providerId: "x",
        modelId: "m",
        modelRef: "r",
      });
    },
  } as unknown as LlmService;
  return { llm, calls, purposes };
}

const post = (
  app: ReturnType<typeof createLlmProxy>,
  body: unknown,
  token: string | null = TOKEN,
) =>
  app.request("/internal/llm/v1/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });

const logger = pino({ level: "silent" });
const base = {
  model: "desk-memory",
  messages: [
    { role: "system", content: "s" },
    { role: "user", content: "안녕" },
  ],
};

describe("internal llm proxy", () => {
  it("토큰이 없거나 틀리면 401", async () => {
    const { llm } = fakeLlm();
    const app = createLlmProxy({ llm, token: () => TOKEN, logger });
    expect((await post(app, base, null)).status).toBe(401);
    expect((await post(app, base, "wrong")).status).toBe(401);
    const off = createLlmProxy({ llm, token: () => null, logger });
    expect((await post(off, base)).status).toBe(401);
  });

  it("텍스트 응답을 OpenAI 형식으로 주고 memory 용도로 실행한다 (model 값은 무시)", async () => {
    const { llm, purposes } = fakeLlm({ text: "답" });
    const app = createLlmProxy({ llm, token: () => TOKEN, logger });
    const res = await post(app, { ...base, temperature: 0.1, max_tokens: 64000 });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      choices: Array<{ message: { content: string }; finish_reason: string }>;
      usage: { prompt_tokens: number };
    };
    expect(json.choices[0]?.message.content).toBe("답");
    expect(json.choices[0]?.finish_reason).toBe("stop");
    expect(json.usage.prompt_tokens).toBe(50);
    expect(purposes).toEqual(["memory"]);
  });

  it("json_schema는 구조화 출력으로 실행해 JSON 문자열을 준다", async () => {
    const { llm } = fakeLlm({ text: '{"query":"x","max_tokens":null,"reason":"r"}' });
    const app = createLlmProxy({ llm, token: () => TOKEN, logger });
    const res = await post(app, {
      ...base,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "response",
          strict: true,
          schema: {
            type: "object",
            properties: {
              query: { type: "string" },
              max_tokens: { anyOf: [{ type: "integer" }, { type: "null" }] },
              reason: { type: "string" },
            },
            required: ["query", "max_tokens", "reason"],
            additionalProperties: false,
          },
        },
      },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    expect(JSON.parse(json.choices[0]?.message.content ?? "")).toEqual({
      query: "x",
      max_tokens: null,
      reason: "r",
    });
  });

  it.each([
    [{ ...base, stream: true }],
    [{ ...base, tools: [] }],
    [{ ...base, n: 2 }],
    [{ ...base, unknown_field: 1 }],
    [{ model: "x", messages: [] }],
    [{ model: "x", messages: [{ role: "tool", content: "x" }] }],
  ])("지원하지 않는 요청은 400: %#", async (body) => {
    const { llm } = fakeLlm();
    const app = createLlmProxy({ llm, token: () => TOKEN, logger });
    expect((await post(app, body)).status).toBe(400);
  });

  it("예산 초과는 429 + Retry-After, 미설정은 503", async () => {
    const a = createLlmProxy({
      llm: fakeLlm({ fail: new AppError(ErrorCode.BudgetExceeded, "x") }).llm,
      token: () => TOKEN,
      logger,
    });
    const r = await post(a, base);
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThanOrEqual(60);
    const b = createLlmProxy({
      llm: fakeLlm({ fail: new AppError(ErrorCode.LlmNotConfigured, "x") }).llm,
      token: () => TOKEN,
      logger,
    });
    expect((await post(b, base)).status).toBe(503);
  });

  it("json_object는 JSON 모드로 실행해 JSON 문자열을 준다", async () => {
    const { llm, calls } = fakeLlm({ text: '{"facts":[]}' });
    const app = createLlmProxy({ llm, token: () => TOKEN, logger });
    const res = await post(app, { ...base, response_format: { type: "json_object" } });
    const json = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    expect(JSON.parse(json.choices[0]?.message.content ?? "")).toEqual({ facts: [] });
    expect(JSON.stringify(calls[0])).toContain('"responseFormat":{"type":"json"');
  });

  it("허용된 컨테이너가 아니면 토큰이 맞아도 403 (심층 방어)", async () => {
    const app = createLlmProxy({
      llm: fakeLlm().llm,
      token: () => TOKEN,
      logger,
      allowRemote: () => Promise.resolve(false),
    });
    expect((await post(app, base)).status).toBe(403);
  });

  it("다른 경로는 404", async () => {
    const app = createLlmProxy({ llm: fakeLlm().llm, token: () => TOKEN, logger });
    expect((await app.request("/api/health")).status).toBe(404);
  });
});

describe("bearerMatches", () => {
  it("정확히 같은 토큰만 통과", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(TOKEN, TOKEN)).toBe(false);
    expect(bearerMatches(undefined, TOKEN)).toBe(false);
    expect(bearerMatches("Bearer ", TOKEN)).toBe(false);
  });
});
