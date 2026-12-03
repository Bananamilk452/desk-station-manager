import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// monitor API (T7.9~T7.12). 로그는 민감할 수 있어 재인증 + 감사 로그.

export function monitorRoutes(core: Core) {
  return new Hono<AppEnv>()
    .get("/overview", async (c) => c.json(await core.monitor.overview()))
    .get("/containers", async (c) => c.json(await core.monitor.containers()))
    .get(
      "/containers/:id/logs",
      requireReauth(core),
      validate("param", z.object({ id: z.string().regex(/^[0-9a-f]{12,64}$/) })),
      validate("query", z.object({ tail: z.coerce.number().int().min(10).max(2000).default(300) })),
      async (c) => {
        const { id } = c.req.valid("param");
        const logs = await core.monitor.logs(id, c.req.valid("query").tail);
        await core.audit.record({
          action: "monitor.logs",
          target: logs.name,
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
        });
        return c.json(logs);
      },
    );
}
