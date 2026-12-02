import { AppError, ErrorCode, SUPPORTED_LOCALES, type SetupState } from "@desk/shared";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { checkPasswordPolicy } from "../auth/password.ts";
import {
  finishPasskeyRegistration,
  passkeys,
  registrationResponseSchema,
  startPasskeyRegistration,
} from "../auth/passkeys.ts";
import { cookieOptions } from "../auth/sessions.ts";
import { signValue, verifySignedValue } from "../auth/tokens.ts";
import { validate } from "../http/validate.ts";
import {
  httpsCheck,
  issueRecoveryCodes,
  passwordCredential,
  setPassword,
  unusedRecoveryCodes,
} from "./helpers.ts";

// 최초 실행 마법사 API (T1.6~T1.13, SPEC 6.2). 설치가 끝나면 setupAndAuth 미들웨어가 전부 410으로 막는다.

const SETUP_COOKIE = "desk_setup";
const SETUP_TTL_MS = 2 * 60 * 60_000;

export const originSchema = z
  .url({ protocol: /^https?$/ })
  .refine((v) => {
    const u = new URL(v);
    return u.pathname === "/" && u.search === "" && u.hash === "" && u.username === "";
  }, "scheme://host[:port] 형식이어야 합니다 (경로 없음)")
  .transform((v) => new URL(v).origin);

export function isValidTimezone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

const basicsSchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES),
  timezone: z.string().max(64).refine(isValidTimezone, "알 수 없는 시간대입니다"),
  publicOrigin: originSchema.nullable(),
});

function requireSetupSession(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const v = verifySignedValue(core.keys.sessionKey, "setup", getCookie(c, SETUP_COOKIE));
    if (v === null || !core.setupToken.active()) {
      throw new AppError(ErrorCode.Unauthorized, "설정 토큰을 먼저 입력하세요");
    }
    await next();
  };
}

async function setupState(c: Context<AppEnv>, core: Core): Promise<SetupState> {
  const owner = await core.owner.ensure();
  return {
    basics: {
      locale: owner.locale,
      timezone: owner.timezone,
      publicOrigin: owner.publicOrigin ?? core.config.envPublicOrigin,
    },
    passwordSet: (await passwordCredential(core))?.passwordHash != null,
    passkeyCount: (await passkeys(core)).length,
    recoveryIssued: (await unusedRecoveryCodes(core)).length > 0,
    httpsCheck: await httpsCheck(c, core),
    masterKey: { source: core.config.masterKey.source, path: core.config.masterKey.path },
  };
}

export function setupRoutes(core: Core) {
  const guard = requireSetupSession(core);

  return new Hono<AppEnv>()
    .post(
      "/token",
      validate("json", z.object({ token: z.string().min(1).max(256) })),
      async (c) => {
        const keys = [`setup-ip:${c.var.req.ip ?? "unknown"}`, "setup"];
        const decision = core.limiter.check(keys);
        if (!decision.allowed) {
          c.header("Retry-After", String(Math.ceil(decision.retryAfterMs / 1000)));
          throw new AppError(
            ErrorCode.RateLimited,
            "시도가 너무 많습니다. 잠시 후 다시 시도하세요",
          );
        }
        if (!core.setupToken.verify(c.req.valid("json").token)) {
          core.limiter.fail(keys);
          await core.audit.record({ action: "setup.token", success: false, req: c.var.req });
          throw new AppError(ErrorCode.Unauthorized, "설정 토큰이 올바르지 않습니다");
        }
        core.limiter.succeed(keys);
        await core.owner.ensure();
        setCookie(
          c,
          SETUP_COOKIE,
          signValue(core.keys.sessionKey, "setup", {}, SETUP_TTL_MS),
          cookieOptions(c.var.req, SETUP_TTL_MS / 1000),
        );
        await core.audit.record({ action: "setup.token", req: c.var.req });
        return c.json({ ok: true });
      },
    )
    .get("/state", guard, async (c) => c.json(await setupState(c, core)))
    .put("/basics", guard, validate("json", basicsSchema), async (c) => {
      const body = c.req.valid("json");
      await core.owner.update({
        locale: body.locale,
        timezone: body.timezone,
        publicOrigin: body.publicOrigin,
      });
      return c.json(await setupState(c, core));
    })
    .post(
      "/password",
      guard,
      validate("json", z.object({ password: z.string().max(1024) })),
      async (c) => {
        const { password } = c.req.valid("json");
        const policy = checkPasswordPolicy(password);
        if (!policy.ok) throw new AppError(ErrorCode.ValidationFailed, policy.reason);
        await setPassword(core, password);
        await core.audit.record({ action: "setup.password", req: c.var.req });
        return c.json(await setupState(c, core));
      },
    )
    .post("/passkey/options", guard, async (c) => c.json(await startPasskeyRegistration(c, core)))
    .post(
      "/passkey/verify",
      guard,
      validate(
        "json",
        z.object({ response: registrationResponseSchema, name: z.string().max(64).optional() }),
      ),
      async (c) => {
        const body = c.req.valid("json");
        await finishPasskeyRegistration(c, core, body.response, body.name);
        await core.audit.record({ action: "setup.passkey", req: c.var.req });
        return c.json(await setupState(c, core));
      },
    )
    .post("/recovery-codes", guard, async (c) => {
      const codes = await issueRecoveryCodes(core);
      await core.audit.record({ action: "setup.recovery_codes", req: c.var.req });
      return c.json({ codes });
    })
    .post("/complete", guard, async (c) => {
      const state = await setupState(c, core);
      if (!state.passwordSet)
        throw new AppError(ErrorCode.BadRequest, "패스워드를 먼저 설정하세요");
      if (!state.recoveryIssued)
        throw new AppError(ErrorCode.BadRequest, "복구 코드를 먼저 발급하세요");
      await core.owner.update({ setupCompletedAt: new Date() });
      core.setupToken.revoke();
      deleteCookie(c, SETUP_COOKIE, { path: "/" });
      await core.sessions.create(c, "setup", c.var.req);
      await core.audit.record({ action: "setup.complete", req: c.var.req });
      core.logger.info("setup completed; /api/setup is now locked");
      return c.json({ ok: true });
    });
}
