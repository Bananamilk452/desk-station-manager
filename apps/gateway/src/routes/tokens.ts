import { AppError, ErrorCode, type CaptureConfig } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import { CAPTURE_TARGETS } from "../capture/service.ts";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// API 토큰 관리 (T13.12) 🔒: 발급은 세션 + 최근 재인증만, 원문은 발급 응답에서 한 번만. 폐기는 노출을 줄이는 쪽이라
// 재인증 없이 한다(공유 링크와 같다). 에이전트 도구/자동화/모듈 ctx에는 같은 경로가 없다.

const idParam = z.object({ id: z.uuid() });

export function tokenRoutes(core: Core) {
  const audit = (
    c: { var: AppEnv["Variables"] },
    action: string,
    target: string,
    meta: Record<string, unknown>,
  ) =>
    core.audit.record({
      action,
      target,
      req: c.var.req,
      sessionId: c.var.session?.id ?? null,
      meta,
    });

  return new Hono<AppEnv>()
    .get("/", async (c) => c.json({ items: await core.capture.listTokens() }))
    .get("/capture", async (c) => {
      const s = await core.capture.settings();
      const origin = ((await core.publicOrigin()) ?? c.var.req.selfOrigin).replace(/\/$/, "");
      const body: CaptureConfig = {
        endpoint: `${origin}/api/capture`,
        noteInbox: s.noteInbox,
        taskProject: s.taskProject,
        fileFolder: s.fileFolder,
        maxFileMb: s.maxFileMb,
        ipAllowlist: s.ipAllowlist,
        available: {
          note: core.shareTargets.get(CAPTURE_TARGETS.note) !== null,
          task: core.shareTargets.get(CAPTURE_TARGETS.task) !== null,
          file: core.shareTargets.get(CAPTURE_TARGETS.file) !== null,
        },
      };
      return c.json(body);
    })
    .post(
      "/",
      requireReauth(core),
      validate("json", z.object({ name: z.string().trim().min(1).max(80) })),
      async (c) => {
        const r = await core.capture.createToken(c.req.valid("json").name);
        // 원문은 남기지 않는다 (앞부분만)
        await audit(c, "api_token.create", r.token.id, {
          name: r.token.name,
          prefix: r.token.prefix,
          scope: r.token.scope,
        });
        return c.json(r);
      },
    )
    .delete("/:id", validate("param", idParam), async (c) => {
      const t = await core.capture.revokeToken(c.req.valid("param").id);
      if (t === null) throw new AppError(ErrorCode.NotFound, "토큰을 찾을 수 없습니다");
      await audit(c, "api_token.revoke", t.id, { name: t.name, prefix: t.prefix });
      return c.json({ token: t });
    });
}
