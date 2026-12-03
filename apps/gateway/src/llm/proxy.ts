import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { generateText, jsonSchema, Output } from "@desk/llm";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { bearerMatches } from "../core/internal-token.ts";
import type { Logger } from "../logger.ts";
import { monthStart, type LlmService } from "./service.ts";

// gateway 내부 LLM 프록시 (T6.48, ADR 032, 036) 🔒
// Hindsight가 부르는 OpenAI 호환 `POST /internal/llm/v1/chat/completions`. memory 네트워크에서만 닿는 별도 포트(8090)에서 열고
// 공개 포트의 라우트/인증 미들웨어와 섞지 않는다. 요청한 model은 무시하고 getModel("memory")로 실행한다 (사용량 `memory`, 예산 적용).

export const PROXY_MAX_BODY = 2 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 16_384;

const chatMessage = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string().max(1_000_000),
});

export const chatRequestSchema = z
  .object({
    model: z.string().max(200),
    messages: z.array(chatMessage).min(1).max(200),
    max_tokens: z.number().int().positive().optional(),
    max_completion_tokens: z.number().int().positive().optional(),
    temperature: z.number().min(0).max(2).optional(),
    response_format: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("text") }),
        z.object({ type: z.literal("json_object") }),
        z.object({
          type: z.literal("json_schema"),
          json_schema: z.object({
            name: z.string().max(200),
            strict: z.boolean().optional(),
            description: z.string().max(2000).optional(),
            schema: z.record(z.string(), z.unknown()),
          }),
        }),
      ])
      .optional(),
    stream: z.literal(false).optional(),
    n: z.literal(1).optional(),
    // 무해한 선택 필드는 받아서 무시한다
    seed: z.number().optional(),
    user: z.string().optional(),
    reasoning_effort: z.string().optional(),
    service_tier: z.string().optional(),
    prompt_cache_key: z.string().optional(),
    top_p: z.number().optional(),
    stop: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .strict();

/** @hono/node-server 소켓의 원격 주소 */
function remoteAddress(c: Context): string | null {
  const env: unknown = c.env;
  if (env !== null && typeof env === "object" && "incoming" in env) {
    const incoming: unknown = env.incoming;
    if (incoming !== null && typeof incoming === "object" && "socket" in incoming) {
      const socket: unknown = incoming.socket;
      if (socket !== null && typeof socket === "object" && "remoteAddress" in socket)
        return typeof socket.remoteAddress === "string"
          ? socket.remoteAddress.replace(/^::ffff:/, "")
          : null;
    }
  }
  return null;
}

/** compose 서비스 이름의 현재 IP와 비교한다 (컨테이너가 다시 만들어지면 IP가 바뀌므로 매번 조회) */
export function allowHost(host: string): (ip: string | null) => Promise<boolean> {
  return async (ip) => {
    if (ip === null) return false;
    try {
      const addrs = await lookup(host, { all: true });
      return addrs.some((a) => a.address.replace(/^::ffff:/, "") === ip);
    } catch {
      return false;
    }
  };
}

function oaiError(status: number, message: string, type: string, code: string) {
  return { status, body: { error: { message, type, code } } };
}

export function createLlmProxy(deps: {
  llm: LlmService;
  token: () => string | null;
  logger: Logger;
  /** 요청한 쪽 IP가 허용된 컨테이너(hindsight)인가. 없으면 토큰만 본다 (심층 방어) */
  allowRemote?: (ip: string | null) => Promise<boolean>;
}) {
  const app = new Hono();
  app.post("/internal/llm/v1/chat/completions", async (c) => {
    if (deps.allowRemote !== undefined && !(await deps.allowRemote(remoteAddress(c)))) {
      return c.json(oaiError(403, "forbidden", "invalid_request_error", "forbidden").body, 403);
    }
    const token = deps.token();
    if (token === null || !bearerMatches(c.req.header("authorization"), token)) {
      const e = oaiError(401, "invalid token", "invalid_request_error", "invalid_api_key");
      return c.json(e.body, 401);
    }
    const len = Number(c.req.header("content-length") ?? "0");
    if (len > PROXY_MAX_BODY)
      return c.json(
        oaiError(413, "request too large", "invalid_request_error", "too_large").body,
        413,
      );
    const text = await c.req.text();
    if (text.length > PROXY_MAX_BODY)
      return c.json(
        oaiError(413, "request too large", "invalid_request_error", "too_large").body,
        413,
      );
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return c.json(
        oaiError(400, "invalid JSON", "invalid_request_error", "invalid_json").body,
        400,
      );
    }
    const parsed = chatRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join(".") ?? "";
      return c.json(
        oaiError(
          400,
          `unsupported request field: ${path}`,
          "invalid_request_error",
          "invalid_request",
        ).body,
        400,
      );
    }
    const req = parsed.data;
    const maxOutputTokens = Math.min(
      req.max_completion_tokens ?? req.max_tokens ?? 4096,
      MAX_OUTPUT_TOKENS,
    );
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = req.messages
      .filter((m) => m.role !== "system")
      .map((m) =>
        m.role === "user"
          ? { role: "user" as const, content: m.content }
          : { role: "assistant" as const, content: m.content },
      );
    try {
      const { model, modelId } = await deps.llm.getModel("memory", { feature: "memory" });
      const common = {
        model,
        ...(system === "" ? {} : { instructions: system }),
        messages,
        maxOutputTokens,
        maxRetries: 1,
        ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
        abortSignal: AbortSignal.timeout(170_000),
      };
      let content: string;
      let finish: string;
      let usage: { inputTokens?: number | undefined; outputTokens?: number | undefined };
      if (req.response_format?.type === "json_schema") {
        const r = await generateText({
          ...common,
          output: Output.object({
            schema: jsonSchema(req.response_format.json_schema.schema),
            name: req.response_format.json_schema.name,
          }),
        });
        content = JSON.stringify(r.output);
        finish = r.finishReason;
        usage = r.usage;
      } else if (req.response_format?.type === "json_object") {
        // provider의 JSON 모드를 켠다. 스키마는 프롬프트에 있고 검증/재질문은 Hindsight가 한다
        const r = await generateText({ ...common, output: Output.json() });
        content = JSON.stringify(r.output);
        finish = r.finishReason;
        usage = r.usage;
      } else {
        const r = await generateText(common);
        content = r.text;
        finish = r.finishReason;
        usage = r.usage;
      }
      const prompt = usage.inputTokens ?? 0;
      const completion = usage.outputTokens ?? 0;
      return c.json({
        id: `chatcmpl-${randomUUID()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: modelId,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: finish === "length" ? "length" : "stop",
          },
        ],
        usage: {
          prompt_tokens: prompt,
          completion_tokens: completion,
          total_tokens: prompt + completion,
        },
      });
    } catch (err) {
      if (err instanceof AppError && err.code === ErrorCode.BudgetExceeded) {
        const next = monthStart();
        next.setUTCMonth(next.getUTCMonth() + 1);
        const retry = Math.max(60, Math.ceil((next.getTime() - Date.now()) / 1000));
        c.header("Retry-After", String(retry));
        return c.json(
          oaiError(429, "monthly LLM budget exceeded", "rate_limit_error", "budget_exceeded").body,
          429,
        );
      }
      if (err instanceof AppError && err.code === ErrorCode.LlmNotConfigured)
        return c.json(
          oaiError(503, "memory model not configured", "server_error", "not_configured").body,
          503,
        );
      deps.logger.warn(
        { err: err instanceof Error ? err.name : "error" },
        "memory llm proxy call failed",
      );
      return c.json(
        oaiError(502, "upstream LLM error", "server_error", "upstream_error").body,
        502,
      );
    }
  });
  app.notFound((c) =>
    c.json(oaiError(404, "not found", "invalid_request_error", "not_found").body, 404),
  );
  return app;
}
