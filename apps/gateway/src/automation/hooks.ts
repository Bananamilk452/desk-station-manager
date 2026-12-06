import { AppError, ErrorCode, errorBody } from "@desk/shared";
import { Hono } from "hono";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { LoginLimiter } from "../auth/rate-limit.ts";
import { WEBHOOK_MAX_BODY } from "./webhook.ts";

// 자동화 웹훅 공개 경로 `POST /api/hooks/:ruleId` (SPEC 5.1, 7.20, T12.5) 🔒
// - 세션 인증 밖이다. 규칙마다 받은 시크릿(또는 HMAC 서명)으로만 인증하고, 이 시크릿으로는 다른 API를 부를 수 없다.
// - 없는 규칙/웹훅 아님/인증 실패는 모두 같은 404다 (규칙이 있는지 드러내지 않는다).
// - 본문 크기 제한, IP당/규칙당 rate limit, 인증 실패는 IP 단위 지수 백오프. 본문은 외부 콘텐츠로 다룬다.
// - IP allowlist는 메인 허용 대역을 그대로 쓴다 (app.ts의 ipAllowlist가 먼저 막는다).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function notFound(): AppError {
  return new AppError(ErrorCode.NotFound, "요청한 API를 찾을 수 없습니다");
}

export interface HookRouteOptions {
  now?: () => number;
  requestsPerMinute?: number;
}

export function hookRoutes(core: Core, opts: HookRouteOptions = {}) {
  const now = opts.now ?? Date.now;
  const perMinute = opts.requestsPerMinute ?? 60;
  const rate = new LoginLimiter(
    {
      freeFailures: Number.MAX_SAFE_INTEGER,
      baseDelayMs: 0,
      maxDelayMs: 0,
      maxAttemptsPerWindow: perMinute,
      windowMs: 60_000,
      forgetAfterMs: 60_000,
    },
    now,
  );
  const failures = new LoginLimiter(
    {
      freeFailures: 5,
      baseDelayMs: 2_000,
      maxDelayMs: 15 * 60_000,
      maxAttemptsPerWindow: Number.MAX_SAFE_INTEGER,
      windowMs: 60_000,
      forgetAfterMs: 24 * 60 * 60_000,
    },
    now,
  );
  const sweeper = setInterval(() => {
    rate.prune();
    failures.prune();
  }, 5 * 60_000);
  sweeper.unref();

  return new Hono<AppEnv>().post("/:ruleId", async (c) => {
    const ruleId = c.req.param("ruleId");
    const ip = c.var.req.ip ?? "unknown";
    const r = rate.check([`ip:${ip}`, `rule:${ruleId}`]);
    const f = failures.check([`ip:${ip}`]);
    for (const d of [r, f]) {
      if (!d.allowed) {
        c.header("Retry-After", String(Math.ceil(d.retryAfterMs / 1000)));
        return c.json(errorBody(ErrorCode.RateLimited, "요청이 너무 많습니다"), 429);
      }
    }
    if (!UUID_RE.test(ruleId)) throw notFound();
    const declared = Number(c.req.header("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > WEBHOOK_MAX_BODY)
      return c.json(errorBody(ErrorCode.BadRequest, "본문이 너무 큽니다"), 413);
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > WEBHOOK_MAX_BODY)
      return c.json(errorBody(ErrorCode.BadRequest, "본문이 너무 큽니다"), 413);
    const body = new TextDecoder("utf-8", { fatal: false }).decode(buf);
    const pick = (n: string) => c.req.header(n);
    const res = await core.automation.receiveWebhook(ruleId, {
      body,
      headers: {
        "x-desk-webhook-secret": pick("x-desk-webhook-secret"),
        authorization: pick("authorization"),
        "x-desk-timestamp": pick("x-desk-timestamp"),
        "x-desk-signature": pick("x-desk-signature"),
        "x-hub-signature-256": pick("x-hub-signature-256"),
        "content-type": pick("content-type"),
      },
    });
    if (!res.ok) {
      const n = failures.fail([`ip:${ip}`]);
      // 시크릿/서명 값은 남기지 않는다
      core.logger.warn({ ip, ruleId, failures: n }, "automation webhook rejected");
      if (n === 10)
        await core.audit.record({
          action: "automation.webhook.rejected",
          target: ruleId,
          success: false,
          req: c.var.req,
          meta: { failures: n },
        });
      throw notFound();
    }
    failures.succeed([`ip:${ip}`]);
    return c.json({ accepted: res.accepted }, 202);
  });
}
