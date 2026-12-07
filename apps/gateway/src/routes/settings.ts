import { AppError, DEVICE_ID_HEADER, deviceIdSchema, ErrorCode } from "@desk/shared";
import { MODULE_ID_PATTERN } from "@desk/module-sdk";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// 설정 API (T1.38, T1.39). device 범위는 X-Desk-Device 헤더의 기기 ID로 구분한다.

const moduleParam = z.object({ moduleId: z.string().regex(MODULE_ID_PATTERN) });

/** 저장에 재인증이 필요한 설정 (공유 링크 켜기/허용 대역, T11.13, T11.18) */
const REAUTH_SETTINGS = new Set(["share"]);

function deviceIdOf(c: Context<AppEnv>, core: Core, moduleId: string): string | undefined {
  if (core.settings.scopeOf(moduleId) !== "device") return undefined;
  const parsed = deviceIdSchema.safeParse(c.req.header(DEVICE_ID_HEADER));
  if (!parsed.success)
    throw new AppError(ErrorCode.BadRequest, `${DEVICE_ID_HEADER} 헤더가 필요합니다`);
  return parsed.data;
}

function ensureModule(core: Core, moduleId: string) {
  if (!core.settings.has(moduleId))
    throw new AppError(ErrorCode.NotFound, "설정이 없는 모듈입니다");
}

export function settingsRoutes(core: Core) {
  return (
    new Hono<AppEnv>()
      .get("/:moduleId", validate("param", moduleParam), async (c) => {
        const { moduleId } = c.req.valid("param");
        ensureModule(core, moduleId);
        const deviceId = deviceIdOf(c, core, moduleId);
        return c.json(await core.settings.getResponse(moduleId, deviceId));
      })
      .put(
        "/:moduleId",
        validate("param", moduleParam),
        validate("json", z.object({ values: z.record(z.string(), z.unknown()) })),
        async (c) => {
          const { moduleId } = c.req.valid("param");
          ensureModule(core, moduleId);
          if (REAUTH_SETTINGS.has(moduleId)) {
            const s = c.var.session;
            if (s === null || !core.sessions.isReauthValid(s))
              throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
          }
          const deviceId = deviceIdOf(c, core, moduleId);
          const { values } = c.req.valid("json");
          const res = await core.settings.save(moduleId, values, {
            ...(deviceId === undefined ? {} : { deviceId }),
            req: c.var.req,
          });
          if (res.scope === "system") {
            await core.audit.record({
              action: "settings.update",
              target: moduleId,
              req: c.var.req,
              sessionId: c.var.session?.id ?? null,
              // 어떤 필드가 바뀌었는지만 남기고 값은 남기지 않는다.
              meta: { fields: Object.keys(values) },
            });
          }
          return c.json(res);
        },
      )
      // 시크릿 조회는 재인증이 필요하다 (T1.39, SPEC 6.3)
      .get(
        "/:moduleId/secrets/:field",
        requireReauth(core),
        validate(
          "param",
          moduleParam.extend({ field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/) }),
        ),
        async (c) => {
          const { moduleId, field } = c.req.valid("param");
          ensureModule(core, moduleId);
          const value = await core.settings.getSecret(moduleId, field);
          await core.audit.record({
            action: "settings.secret.read",
            target: `${moduleId}.${field}`,
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
          });
          return c.json({ value });
        },
      )
  );
}
