import type { ShareFile } from "@desk/module-sdk/server";
import { AppError, captureInputSchema, ErrorCode, errorBody } from "@desk/shared";
import { Hono } from "hono";
import { LoginLimiter } from "../auth/rate-limit.ts";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { checkContentLength, readMultipart } from "../share-target/multipart.ts";
import { parseBearer, prefixOf } from "./tokens.ts";

// 빠른 메모 공개 경로 `POST /api/capture` (SPEC 5.1, 7.15.2, T13.13) 🔒
// - 세션 인증 밖이다. `Authorization: Bearer <API 토큰>`(범위 capture)으로만 인증하고, 세션 쿠키는 보지 않는다.
//   이 토큰으로는 다른 API를 부를 수 없다 (setupAndAuth는 세션만 받는다).
// - 입력은 zod(JSON 또는 multipart의 같은 필드 + file 하나). 저장은 받은 메모/받은 할 일/지정 폴더뿐이고
//   에이전트는 시작하지 않는다.
// - IP allowlist는 빠른 메모 전용 대역(app.ts ipAllowlist), IP/토큰당 rate limit, 인증 실패는 IP 단위 지수 백오프,
//   감사 로그. 로그에는 토큰 앞부분만 남긴다.

const JSON_MAX = 256 * 1024;

export interface CaptureRouteOptions {
  now?: () => number;
  requestsPerMinute?: number;
}

export function captureRoutes(core: Core, opts: CaptureRouteOptions = {}) {
  const now = opts.now ?? Date.now;
  const perMinute = opts.requestsPerMinute ?? 30;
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

  return new Hono<AppEnv>().post("/", async (c) => {
    const ip = c.var.req.ip ?? "unknown";
    const header = c.req.header("authorization");
    const secret = parseBearer(header);
    const keys = [`ip:${ip}`, ...(secret === null ? [] : [`token:${prefixOf(secret)}`])];
    for (const d of [rate.check(keys), failures.check([`ip:${ip}`])]) {
      if (!d.allowed) {
        c.header("Retry-After", String(Math.ceil(d.retryAfterMs / 1000)));
        return c.json(errorBody(ErrorCode.RateLimited, "요청이 너무 많습니다"), 429);
      }
    }
    const token = secret === null ? null : await core.capture.verify(secret, c.var.req.ip);
    if (token === null) {
      const n = failures.fail([`ip:${ip}`]);
      core.logger.warn(
        { ip, failures: n, prefix: secret === null ? null : prefixOf(secret) },
        "capture token rejected",
      );
      if (n === 5 || n === 20)
        await core.audit.record({
          action: "capture.auth_failed",
          success: false,
          req: c.var.req,
          meta: { failures: n },
        });
      c.header("WWW-Authenticate", 'Bearer realm="capture"');
      return c.json(errorBody(ErrorCode.Unauthorized, "API 토큰이 올바르지 않습니다"), 401);
    }
    failures.succeed([`ip:${ip}`]);

    const s = await core.capture.settings();
    const maxFile = s.maxFileMb * 1024 * 1024;
    const ct = (c.req.header("content-type") ?? "").toLowerCase();
    let raw: unknown;
    let file: ShareFile | null = null;
    if (ct.startsWith("multipart/form-data")) {
      checkContentLength(c.req.header("content-length"), maxFile + JSON_MAX);
      const parsed = await readMultipart(c.req.raw, {
        fileFields: ["file"],
        maxTotal: maxFile,
        maxFiles: 1,
      });
      raw = parsed.fields;
      file = parsed.files[0] ?? null;
    } else if (ct.startsWith("application/json")) {
      checkContentLength(c.req.header("content-length"), JSON_MAX);
      try {
        raw = await c.req.json<unknown>();
      } catch {
        throw new AppError(ErrorCode.BadRequest, "JSON 본문을 읽지 못했습니다");
      }
    } else {
      throw new AppError(
        ErrorCode.BadRequest,
        "application/json 또는 multipart/form-data로 보내 주세요",
      );
    }
    const input = captureInputSchema.safeParse(raw);
    if (!input.success)
      throw new AppError(
        ErrorCode.ValidationFailed,
        input.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`)
          .join("; "),
      );
    const res = await core.capture.capture(input.data, file, { token, req: c.var.req });
    return c.json({ ok: true, ...res }, 201);
  });
}
