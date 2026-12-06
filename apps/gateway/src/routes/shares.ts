import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// 공유 링크 관리 API (T11.14, T11.19, T11.20). 공개 경로는 share/public.ts.
// 🔒 생성은 세션 + 최근 재인증만. 에이전트 도구/자동화/모듈 ctx에는 같은 경로가 없다 (ADR 048).

const idParam = z.object({ id: z.uuid() });

const createInput = z.object({
  path: z.string().min(1).max(4096),
  expiresAt: z.iso.datetime({ offset: true }),
  maxDownloads: z.number().int().min(1).max(100_000).nullable().default(null),
  password: z.string().min(4).max(256).nullable().default(null),
  note: z.string().max(500).nullable().default(null),
  notify: z.boolean().default(false),
});

export function shareRoutes(core: Core) {
  return (
    new Hono<AppEnv>()
      .get("/config", async (c) => {
        const s = await core.share.settings();
        return c.json({
          enabled: s.enabled,
          defaultExpiryDays: s.defaultExpiryDays,
          maxExpiryDays: s.maxExpiryDays,
          publicOrigin: await core.publicOrigin(),
        });
      })
      .get(
        "/",
        validate("query", z.object({ path: z.string().max(4096).optional() })),
        async (c) => {
          const q = c.req.valid("query");
          return c.json({
            items: await core.share.list(q.path === undefined ? {} : { path: q.path }),
          });
        },
      )
      .post("/", requireReauth(core), validate("json", createInput), async (c) => {
        const b = c.req.valid("json");
        const origin = (await core.publicOrigin()) ?? c.var.req.selfOrigin;
        const { link, token } = await core.share.create({
          path: b.path,
          expiresAt: new Date(b.expiresAt),
          maxDownloads: b.maxDownloads,
          password: b.password,
          note: b.note?.trim() === "" ? null : b.note,
          notify: b.notify,
        });
        await core.audit.record({
          action: "share.create",
          target: link.path,
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
          // 토큰은 남기지 않는다
          meta: {
            linkId: link.id,
            expiresAt: link.expiresAt,
            maxDownloads: link.maxDownloads,
            password: link.hasPassword,
          },
        });
        return c.json({ link, url: `${origin.replace(/\/$/, "")}/s/${token}` });
      })
      .get("/:id/access", validate("param", idParam), async (c) =>
        c.json(await core.share.access(c.req.valid("param").id)),
      )
      // 즉시 폐기는 노출을 줄이는 쪽이라 재인증 없이 한다
      .delete("/:id", validate("param", idParam), async (c) => {
        const link = await core.share.revoke(c.req.valid("param").id);
        if (link === null) throw new AppError(ErrorCode.NotFound, "링크를 찾을 수 없습니다");
        await core.audit.record({
          action: "share.revoke",
          target: link.path,
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
          meta: { linkId: link.id },
        });
        return c.json({ link });
      })
  );
}
