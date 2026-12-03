import { AppError, DEVICE_ID_HEADER, ErrorCode, type SystemStatus } from "@desk/shared";
import { MODULE_ID_PATTERN } from "@desk/module-sdk";
import { REAUTH_HEADER } from "@desk/module-sdk/server";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { passkeys } from "../auth/passkeys.ts";
import { validate } from "../http/validate.ts";

export function systemRoutes(core: Core, version: string) {
  return new Hono<AppEnv>().get("/status", async (c) => {
    const owner = await core.owner.get();
    const installed = owner?.setupCompletedAt != null;
    const body: SystemStatus = {
      installed,
      version,
      https: c.var.req.https,
      secureContext: c.var.req.secureContext,
      publicOrigin: await core.publicOrigin(),
      loginPolicy: installed ? await core.owner.loginPolicy() : null,
      passkeyAvailable: installed && (await passkeys(core)).length > 0,
    };
    return c.json(body);
  });
}

/** 모듈 목록 (T1.34): 셸이 앱 런처와 스포트라이트를 만든다 */
export function moduleRoutes(core: Core) {
  return (
    new Hono<AppEnv>()
      .get("/", (c) => c.json({ items: core.modules.serialized() }))
      // 모듈별 상태 (monitor용). 검색 엔진도 여기에 나온다 (T5.11)
      .get("/health", async (c) => {
        // 6단계: 메모리(Hindsight), MCP 서버, 문서 실행기 상태도 monitor가 같이 본다 (T6.44, T6.55, T6.59)
        const memory = await core.memory.health();
        const mcp = await core.mcp.health();
        const docs =
          core.docs === null
            ? null
            : (await core.docs.health())
              ? { status: "ok" as const }
              : { status: "down" as const, message: "docrunner가 응답하지 않습니다" };
        return c.json({
          ...(await core.modules.health()),
          ...(core.search.configured ? { search: await core.search.health() } : {}),
          ...(memory === null ? {} : { memory }),
          ...(mcp === null ? {} : { mcp }),
          ...(docs === null ? {} : { docrunner: docs }),
        });
      })
      .all(
        "/:moduleId/*",
        validate("param", z.object({ moduleId: z.string().regex(MODULE_ID_PATTERN) })),
        async (c) => {
          const mod = core.modules.get(c.req.valid("param").moduleId);
          if (mod?.fetch == null) throw new AppError(ErrorCode.NotFound, "모듈 API가 없습니다");
          const url = new URL(c.req.url);
          url.pathname = url.pathname.replace(`/api/modules/${mod.manifest.id}`, "") || "/";
          const request = new Request(url, c.req.raw);
          // 내부 헤더(x-desk-*)는 gateway만 붙인다. 클라이언트가 보낸 값은 지운다 (ADR 012).
          for (const name of Array.from(request.headers.keys())) {
            if (name.toLowerCase().startsWith("x-desk-") && name.toLowerCase() !== DEVICE_ID_HEADER)
              request.headers.delete(name);
          }
          const session = c.var.session;
          if (session !== null && core.sessions.isReauthValid(session)) {
            request.headers.set(REAUTH_HEADER, "1");
          }
          return mod.fetch(request);
        },
      )
  );
}

export function auditRoutes(core: Core) {
  return new Hono<AppEnv>().get(
    "/",
    validate(
      "query",
      z.object({
        cursor: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        action: z.string().max(64).optional(),
      }),
    ),
    async (c) => {
      const q = c.req.valid("query");
      return c.json(
        await core.audit.list({
          limit: q.limit,
          ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
          ...(q.action === undefined ? {} : { action: q.action }),
        }),
      );
    },
  );
}
