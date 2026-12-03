import {
  accountServiceSchema,
  AppError,
  credentialAccountInputSchema,
  ErrorCode,
  oauthProviderSchema,
  type AccountsOverview,
  type DavOverview,
} from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { DAV_PREFIX } from "../dav/proxy.ts";
import { DAV_USERNAME } from "../dav/passwords.ts";
import { requireReauth, requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// 연결된 계정 API (T3.1~T3.8). 계정을 만들고/바꾸고/지우는 동작은 재인증이 필요하다 (SPEC 6.3, T3.8).

const idParam = z.object({ id: z.uuid() });
const providerParam = z.object({ provider: oauthProviderSchema });

const updateSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  password: z.string().min(1).max(4096).optional(),
  smtpPassword: z.string().min(1).max(4096).optional(),
  secret: z.string().min(1).max(4096).optional(),
});

export function accountRoutes(core: Core) {
  const audit = (
    c: { var: AppEnv["Variables"] },
    action: string,
    target: string | null,
    meta?: Record<string, unknown>,
  ) =>
    core.audit.record({
      action,
      target,
      req: c.var.req,
      sessionId: c.var.session?.id ?? null,
      ...(meta === undefined ? {} : { meta }),
    });

  return (
    new Hono<AppEnv>()
      .get("/", async (c) => {
        const avail = await core.accounts.availability();
        const body: AccountsOverview = {
          items: await core.accounts.list(),
          oauth: {
            available: avail.available,
            reason: avail.reason,
            redirectUri: avail.redirectUri,
            clients: await core.accounts.clients(),
          },
        };
        return c.json(body);
      })
      .put(
        "/oauth-clients/:provider",
        requireReauth(core),
        validate("param", providerParam),
        validate(
          "json",
          z.object({
            clientId: z.string().trim().min(8).max(300),
            clientSecret: z.string().trim().min(8).max(500).optional(),
            tenant: z
              .string()
              .trim()
              .regex(/^[A-Za-z0-9.-]{1,64}$/, "테넌트 형식 오류")
              .optional(),
          }),
        ),
        async (c) => {
          const { provider } = c.req.valid("param");
          await core.accounts.setClient(provider, c.req.valid("json"));
          await audit(c, "accounts.oauth_client.update", provider);
          return c.json({ ok: true });
        },
      )
      .delete(
        "/oauth-clients/:provider",
        requireReauth(core),
        validate("param", providerParam),
        async (c) => {
          const { provider } = c.req.valid("param");
          await core.accounts.deleteClient(provider);
          await audit(c, "accounts.oauth_client.delete", provider);
          return c.json({ ok: true });
        },
      )
      .post(
        "/oauth/start",
        requireReauth(core),
        validate(
          "json",
          z.object({
            provider: oauthProviderSchema,
            services: z
              .array(accountServiceSchema.exclude(["send"]))
              .min(1)
              .max(3),
            accountId: z.uuid().nullable().default(null),
          }),
        ),
        async (c) => {
          const session = requireSession(c);
          const b = c.req.valid("json");
          const res = await core.accounts.startOAuth({ ...b, sessionId: session.id });
          await audit(c, "accounts.oauth.start", b.provider, { services: b.services });
          return c.json(res);
        },
      )
      // 콜백 페이지(/oauth/callback)가 같은 출처에서 호출한다. state는 시작한 세션에 묶여 있고 1회용이다.
      .post(
        "/oauth/complete",
        validate(
          "json",
          z.object({ state: z.string().min(20).max(200), code: z.string().min(1).max(2048) }),
        ),
        async (c) => {
          const session = requireSession(c);
          const b = c.req.valid("json");
          try {
            const res = await core.accounts.completeOAuth({ ...b, sessionId: session.id });
            await audit(c, "accounts.connect", res.account.id, {
              kind: res.account.kind,
              services: res.account.services,
              reconnected: res.reconnected,
            });
            return c.json(res);
          } catch (err) {
            await audit(c, "accounts.connect", null, {
              error: err instanceof Error ? err.message : "failed",
            });
            throw err;
          }
        },
      )
      .post("/test", validate("json", credentialAccountInputSchema), async (c) => {
        return c.json(await core.accounts.testInput(c.req.valid("json")));
      })
      .post("/", requireReauth(core), validate("json", credentialAccountInputSchema), async (c) => {
        const account = await core.accounts.createCredential(c.req.valid("json"));
        await audit(c, "accounts.create", account.id, { kind: account.kind });
        return c.json({ account });
      })
      .patch(
        "/:id",
        requireReauth(core),
        validate("param", idParam),
        validate("json", updateSchema),
        async (c) => {
          const { id } = c.req.valid("param");
          const b = c.req.valid("json");
          const account = await core.accounts.updateCredential(id, {
            ...(b.label === undefined ? {} : { label: b.label }),
            ...(b.config === undefined ? {} : { config: b.config }),
            ...(b.password === undefined ? {} : { password: b.password }),
            ...(b.smtpPassword === undefined ? {} : { smtpPassword: b.smtpPassword }),
            ...(b.secret === undefined ? {} : { secret: b.secret }),
          });
          // 바뀐 필드 이름만 남긴다 (값은 남기지 않는다)
          await audit(c, "accounts.update", id, { fields: Object.keys(b) });
          return c.json({ account });
        },
      )
      .delete("/:id", requireReauth(core), validate("param", idParam), async (c) => {
        const { id } = c.req.valid("param");
        const removed = await core.accounts.remove(id);
        await audit(c, "accounts.delete", id, { kind: removed.kind });
        return c.json({ ok: true });
      })
      .post("/:id/test", validate("param", idParam), async (c) => {
        const { id } = c.req.valid("param");
        const res = await core.accounts.test(id);
        await audit(c, "accounts.test", id, { ok: res.ok });
        return c.json(res);
      })
  );
}

/** DAV 앱 비밀번호 관리 (T3.12) */
export function davApiRoutes(core: Core) {
  return new Hono<AppEnv>()
    .get("/", async (c) => {
      const origin = await core.publicOrigin();
      const body: DavOverview = {
        username: DAV_USERNAME,
        url: origin === null ? null : `${origin}${DAV_PREFIX}/`,
        available: core.config.radicaleUrl !== null,
        items: await core.davPasswords.list(),
      };
      return c.json(body);
    })
    .post(
      "/passwords",
      requireReauth(core),
      validate("json", z.object({ name: z.string().trim().min(1).max(60) })),
      async (c) => {
        let res;
        try {
          res = await core.davPasswords.create(c.req.valid("json").name);
        } catch (err) {
          throw new AppError(
            ErrorCode.Conflict,
            err instanceof Error ? err.message : "만들지 못했습니다",
          );
        }
        await core.audit.record({
          action: "dav.password.create",
          target: res.item.id,
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
          meta: { name: res.item.name },
        });
        // 원문은 이 응답에서 한 번만 보낸다
        return c.json(res);
      },
    )
    .delete("/passwords/:id", requireReauth(core), validate("param", idParam), async (c) => {
      const { id } = c.req.valid("param");
      if (!(await core.davPasswords.revoke(id)))
        throw new AppError(ErrorCode.NotFound, "앱 비밀번호를 찾을 수 없습니다");
      await core.audit.record({
        action: "dav.password.revoke",
        target: id,
        req: c.var.req,
        sessionId: c.var.session?.id ?? null,
      });
      return c.json({ ok: true });
    });
}
