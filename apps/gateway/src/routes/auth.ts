import { and, eq, schema } from "@desk/db";
import { AppError, ErrorCode, loginPolicySchema, type Me } from "@desk/shared";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { checkPasswordPolicy, verifyAgainstDummy, verifyPassword } from "../auth/password.ts";
import {
  authenticationResponseSchema,
  finishPasskeyAuthentication,
  finishPasskeyRegistration,
  passkeys,
  registrationResponseSchema,
  startPasskeyAuthentication,
  startPasskeyRegistration,
} from "../auth/passkeys.ts";
import { cookieOptions, REAUTH_TTL_MS } from "../auth/sessions.ts";
import { normalizeRecoveryCode, signValue, verifySignedValue } from "../auth/tokens.ts";
import { rpIdOf, webauthnOrigin } from "../auth/webauthn.ts";
import { requireReauth, requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";
import {
  issueRecoveryCodes,
  passwordCredential,
  setPassword,
  unusedRecoveryCodes,
} from "./helpers.ts";
import { originSchema } from "./setup.ts";

// 인증 API (T1.15~T1.25, SPEC 6.3)

const MFA_COOKIE = "desk_mfa";
const MFA_TTL_MS = 5 * 60_000;
/** 연속 실패가 이 배수에 닿을 때마다 알린다 (T1.22) */
const FAILURE_NOTIFY_EVERY = 5;

type LoginMethod = "password" | "passkey" | "recovery";

function limiterKeys(c: Context<AppEnv>) {
  return [`ip:${c.var.req.ip ?? "unknown"}`, "account:owner"];
}

function checkLimit(c: Context<AppEnv>, core: Core) {
  const decision = core.limiter.check(limiterKeys(c));
  if (!decision.allowed) {
    c.header("Retry-After", String(Math.ceil(decision.retryAfterMs / 1000)));
    throw new AppError(
      ErrorCode.RateLimited,
      `시도가 너무 많습니다. ${Math.ceil(decision.retryAfterMs / 1000)}초 후 다시 시도하세요`,
    );
  }
}

async function recordFailure(
  c: Context<AppEnv>,
  core: Core,
  method: LoginMethod,
  purpose: "login" | "reauth",
) {
  const failures = core.limiter.fail(limiterKeys(c));
  await core.audit.record({
    action: `auth.${purpose}`,
    success: false,
    req: c.var.req,
    meta: { method, failures },
  });
  if (failures > 0 && failures % FAILURE_NOTIFY_EVERY === 0) {
    await core.notifications
      .notify({
        category: "security.login_failed",
        title: "로그인 실패가 이어지고 있습니다",
        body: `${failures}회 연속 실패 (IP ${c.var.req.ip ?? "알 수 없음"}, 방식 ${method})`,
        severity: "warning",
        tag: "security.login_failed",
        link: "/app/settings?tab=audit",
      })
      .catch((err: unknown) => core.logger.error({ err }, "login failure notify failed"));
  }
}

async function loginSuccess(c: Context<AppEnv>, core: Core, method: LoginMethod) {
  core.limiter.succeed(limiterKeys(c));
  deleteCookie(c, MFA_COOKIE, { path: "/" });
  const session = await core.sessions.create(c, method, c.var.req);
  await core.audit.record({
    action: "auth.login",
    req: c.var.req,
    sessionId: session.id,
    meta: { method },
  });
  return session;
}

async function reauthSuccess(c: Context<AppEnv>, core: Core, method: LoginMethod) {
  core.limiter.succeed(limiterKeys(c));
  const s = requireSession(c);
  const at = await core.sessions.markReauth(s.id);
  await core.audit.record({
    action: "auth.reauth",
    req: c.var.req,
    sessionId: s.id,
    meta: { method },
  });
  return { reauthValidUntil: new Date(at.getTime() + REAUTH_TTL_MS).toISOString() };
}

async function checkPassword(core: Core, password: string): Promise<boolean> {
  const cred = await passwordCredential(core);
  if (cred?.passwordHash == null) return verifyAgainstDummy(password);
  return verifyPassword(cred.passwordHash, password);
}

const passwordBody = z.object({ password: z.string().min(1).max(1024) });
const passkeyBody = z.object({ response: authenticationResponseSchema });

export function authRoutes(core: Core) {
  const reauth = requireReauth(core);

  return (
    new Hono<AppEnv>()
      // ── 로그인 (T1.16, T1.17, T1.21, T1.23) ───────────────
      .post("/login/password", validate("json", passwordBody), async (c) => {
        checkLimit(c, core);
        if (!(await checkPassword(core, c.req.valid("json").password))) {
          await recordFailure(c, core, "password", "login");
          throw new AppError(ErrorCode.Unauthorized, "패스워드가 올바르지 않습니다");
        }
        const policy = await core.owner.loginPolicy();
        if (policy === "password_and_passkey" && (await passkeys(core)).length > 0) {
          core.limiter.succeed(limiterKeys(c));
          setCookie(
            c,
            MFA_COOKIE,
            signValue(core.keys.sessionKey, "mfa", { step: "password" }, MFA_TTL_MS),
            cookieOptions(c.var.req, MFA_TTL_MS / 1000),
          );
          await core.audit.record({ action: "auth.login.password_step", req: c.var.req });
          return c.json({ status: "passkey_required" as const });
        }
        await loginSuccess(c, core, "password");
        return c.json({ status: "ok" as const });
      })
      .post("/login/passkey/options", async (c) => {
        checkLimit(c, core);
        return c.json(await startPasskeyAuthentication(c, core, "login"));
      })
      .post("/login/passkey/verify", validate("json", passkeyBody), async (c) => {
        checkLimit(c, core);
        const cred = await finishPasskeyAuthentication(
          c,
          core,
          "login",
          c.req.valid("json").response,
        );
        if (cred === null) {
          await recordFailure(c, core, "passkey", "login");
          throw new AppError(ErrorCode.Unauthorized, "패스키를 확인할 수 없습니다");
        }
        if ((await core.owner.loginPolicy()) === "password_and_passkey") {
          const mfa = verifySignedValue(core.keys.sessionKey, "mfa", getCookie(c, MFA_COOKIE));
          if (mfa?.["step"] !== "password") {
            throw new AppError(
              ErrorCode.Unauthorized,
              "패스워드를 먼저 입력하세요 (패스워드 + 패스키 정책)",
            );
          }
        }
        await loginSuccess(c, core, "passkey");
        return c.json({ status: "ok" as const });
      })
      .post(
        "/login/recovery",
        validate("json", z.object({ code: z.string().min(1).max(64) })),
        async (c) => {
          checkLimit(c, core);
          const code = normalizeRecoveryCode(c.req.valid("json").code);
          let matched: string | null = null;
          if (/^[A-Z2-9]{10}$/.test(code)) {
            for (const row of await unusedRecoveryCodes(core)) {
              if (await verifyPassword(row.codeHash, code)) {
                matched = row.id;
                break;
              }
            }
          }
          if (matched === null) {
            await recordFailure(c, core, "recovery", "login");
            throw new AppError(
              ErrorCode.Unauthorized,
              "복구 코드가 올바르지 않거나 이미 사용되었습니다",
            );
          }
          await core.db
            .update(schema.recoveryCodes)
            .set({ usedAt: new Date() })
            .where(eq(schema.recoveryCodes.id, matched));
          await loginSuccess(c, core, "recovery");
          const remaining = (await unusedRecoveryCodes(core)).length;
          await core.notifications
            .notify({
              category: "security.recovery_used",
              title: "복구 코드로 로그인했습니다",
              body: `남은 복구 코드 ${remaining}개. 본인이 아니라면 세션을 정리하고 패스워드를 바꾸세요.`,
              severity: "warning",
              link: "/app/settings?tab=security",
            })
            .catch((err: unknown) => core.logger.error({ err }, "recovery notify failed"));
          return c.json({ status: "ok" as const, remaining });
        },
      )
      .post("/logout", async (c) => {
        const s = c.var.session;
        await core.sessions.destroy(c, s);
        if (s !== null) {
          core.bus.dropSession(s.id);
          await core.audit.record({ action: "auth.logout", req: c.var.req, sessionId: s.id });
        }
        return c.json({ ok: true });
      })
      .get("/me", async (c) => {
        const s = requireSession(c);
        const owner = await core.owner.get();
        if (owner === null) throw new AppError(ErrorCode.SetupRequired, "설치되지 않았습니다");
        const body: Me = {
          session: {
            id: s.id,
            createdAt: s.createdAt.toISOString(),
            method: s.method,
            reauthValidUntil:
              s.reauthAt !== null && core.sessions.isReauthValid(s)
                ? new Date(s.reauthAt.getTime() + REAUTH_TTL_MS).toISOString()
                : null,
          },
          owner: {
            displayName: owner.displayName,
            locale: owner.locale,
            timezone: owner.timezone,
            loginPolicy: await core.owner.loginPolicy(),
            publicOrigin: await core.publicOrigin(),
          },
          passkeyCount: (await passkeys(core)).length,
          secureContext: c.var.req.secureContext,
        };
        return c.json(body);
      })

      // ── 재인증 (T1.20): 패스키 우선, 없으면 패스워드 ─────────
      .get("/reauth/methods", async (c) => {
        const hasPasskey = (await passkeys(core)).length > 0;
        return c.json({
          passkey: hasPasskey && c.var.req.secureContext,
          password: true,
          validForSec: REAUTH_TTL_MS / 1000,
        });
      })
      .post("/reauth/password", validate("json", passwordBody), async (c) => {
        requireSession(c);
        checkLimit(c, core);
        if (!(await checkPassword(core, c.req.valid("json").password))) {
          await recordFailure(c, core, "password", "reauth");
          throw new AppError(ErrorCode.Unauthorized, "패스워드가 올바르지 않습니다");
        }
        return c.json(await reauthSuccess(c, core, "password"));
      })
      .post("/reauth/passkey/options", async (c) => {
        requireSession(c);
        checkLimit(c, core);
        return c.json(await startPasskeyAuthentication(c, core, "reauth"));
      })
      .post("/reauth/passkey/verify", validate("json", passkeyBody), async (c) => {
        requireSession(c);
        checkLimit(c, core);
        const cred = await finishPasskeyAuthentication(
          c,
          core,
          "reauth",
          c.req.valid("json").response,
        );
        if (cred === null) {
          await recordFailure(c, core, "passkey", "reauth");
          throw new AppError(ErrorCode.Unauthorized, "패스키를 확인할 수 없습니다");
        }
        return c.json(await reauthSuccess(c, core, "passkey"));
      })

      // ── 기기(세션) 목록과 원격 로그아웃 (T1.19) ─────────────
      .get("/sessions", async (c) => {
        const current = requireSession(c);
        const rows = await core.sessions.list();
        return c.json({
          items: rows.map((r) => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            lastSeenAt: r.lastSeenAt.toISOString(),
            expiresAt: r.expiresAt.toISOString(),
            ip: r.ip,
            userAgent: r.userAgent,
            method: r.method,
            current: r.id === current.id,
          })),
        });
      })
      .delete(
        "/sessions/:id",
        validate("param", z.object({ id: z.string().min(10).max(100) })),
        async (c) => {
          const current = requireSession(c);
          const { id } = c.req.valid("param");
          if (!(await core.sessions.revoke(id)))
            throw new AppError(ErrorCode.NotFound, "세션을 찾을 수 없습니다");
          core.bus.dropSession(id);
          if (id === current.id) deleteCookie(c, "desk_session", { path: "/" });
          await core.audit.record({
            action: "auth.session.revoke",
            req: c.var.req,
            sessionId: current.id,
            target: id.slice(0, 8),
          });
          return c.json({ ok: true });
        },
      )
      .post("/sessions/revoke-others", async (c) => {
        const current = requireSession(c);
        const others = (await core.sessions.list()).filter((s) => s.id !== current.id);
        const n = await core.sessions.revokeAll(current.id);
        for (const s of others) core.bus.dropSession(s.id);
        await core.audit.record({
          action: "auth.session.revoke_others",
          req: c.var.req,
          sessionId: current.id,
          meta: { count: n },
        });
        return c.json({ revoked: n });
      })

      // ── 패스키 관리 (T1.25) ────────────────────────────
      .get("/passkeys", async (c) => {
        const rows = await passkeys(core);
        const origin = webauthnOrigin(c.var.req.selfOrigin, await core.publicOrigin());
        return c.json({
          items: rows.map((r) => ({
            id: r.id,
            name: r.name,
            createdAt: r.createdAt.toISOString(),
            lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
            deviceType: r.deviceType,
            backedUp: r.backedUp,
            rpId: r.rpId,
          })),
          currentRpId: rpIdOf(origin),
        });
      })
      .post("/passkeys/options", reauth, async (c) =>
        c.json(await startPasskeyRegistration(c, core)),
      )
      .post(
        "/passkeys/verify",
        reauth,
        validate(
          "json",
          z.object({ response: registrationResponseSchema, name: z.string().max(64).optional() }),
        ),
        async (c) => {
          const body = c.req.valid("json");
          const row = await finishPasskeyRegistration(c, core, body.response, body.name);
          await core.audit.record({
            action: "auth.passkey.add",
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
            target: row.id,
          });
          return c.json({ id: row.id });
        },
      )
      .delete("/passkeys/:id", reauth, validate("param", z.object({ id: z.uuid() })), async (c) => {
        const { id } = c.req.valid("param");
        const all = await passkeys(core);
        if ((await core.owner.loginPolicy()) === "password_and_passkey" && all.length <= 1) {
          throw new AppError(
            ErrorCode.Conflict,
            "패스워드 + 패스키 정책에서는 마지막 패스키를 지울 수 없습니다",
          );
        }
        const res = await core.db
          .delete(schema.credentials)
          .where(and(eq(schema.credentials.id, id), eq(schema.credentials.type, "passkey")))
          .returning({ id: schema.credentials.id });
        if (res.length === 0) throw new AppError(ErrorCode.NotFound, "패스키를 찾을 수 없습니다");
        await core.audit.record({
          action: "auth.passkey.remove",
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
          target: id,
        });
        return c.json({ ok: true });
      })

      // ── 로그인 정책, 패스워드, 복구 코드, 공개 주소 ─────────
      .put(
        "/policy",
        reauth,
        validate("json", z.object({ loginPolicy: loginPolicySchema })),
        async (c) => {
          const { loginPolicy } = c.req.valid("json");
          if (loginPolicy === "password_and_passkey" && (await passkeys(core)).length === 0) {
            throw new AppError(ErrorCode.Conflict, "패스키를 먼저 하나 이상 등록하세요");
          }
          await core.owner.update({ loginPolicy });
          await core.audit.record({
            action: "auth.policy",
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
            meta: { loginPolicy },
          });
          return c.json({ loginPolicy });
        },
      )
      .put(
        "/password",
        reauth,
        validate("json", z.object({ password: z.string().max(1024) })),
        async (c) => {
          const { password } = c.req.valid("json");
          const policy = checkPasswordPolicy(password);
          if (!policy.ok) throw new AppError(ErrorCode.ValidationFailed, policy.reason);
          await setPassword(core, password);
          await core.audit.record({
            action: "auth.password.change",
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
          });
          return c.json({ ok: true });
        },
      )
      .post("/recovery-codes", reauth, async (c) => {
        const codes = await issueRecoveryCodes(core);
        await core.audit.record({
          action: "auth.recovery_codes.reissue",
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
        });
        return c.json({ codes });
      })
      .get("/recovery-codes/status", async (c) =>
        c.json({ remaining: (await unusedRecoveryCodes(core)).length }),
      )
      .put(
        "/public-origin",
        reauth,
        validate("json", z.object({ publicOrigin: originSchema.nullable() })),
        async (c) => {
          const { publicOrigin } = c.req.valid("json");
          const before = await core.publicOrigin();
          await core.owner.update({ publicOrigin });
          const hostChanged =
            (before === null ? null : new URL(before).hostname) !==
            (publicOrigin === null ? null : new URL(publicOrigin).hostname);
          await core.audit.record({
            action: "system.public_origin",
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
            meta: { before, after: publicOrigin },
          });
          return c.json({
            publicOrigin,
            rpIdChanged: hostChanged,
            passkeyCount: (await passkeys(core)).length,
          });
        },
      )
  );
}
