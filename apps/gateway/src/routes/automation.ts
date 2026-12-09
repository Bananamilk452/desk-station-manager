import { RUN_STATUSES } from "@desk/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";
import type { MutationContext } from "../automation/service.ts";

// 자동화 관리 API (SPEC 7.20, T12.3~T12.13, ADR 050). 웹훅 공개 경로는 automation/hooks.ts.
// 🔒 허용 목록이 바뀌는 저장은 서비스가 재인증을 요구한다 (규칙 JSON을 통째로 보내도 같은 검사).

const idParam = z.object({ id: z.uuid() });

function mutation(c: Context<AppEnv>, core: Core): MutationContext {
  const s = requireSession(c);
  return { reauthed: core.sessions.isReauthValid(s), req: c.var.req, sessionId: s.id };
}

export function automationRoutes(core: Core) {
  return (
    new Hono<AppEnv>()
      .get("/catalog", async (c) => c.json(await core.automation.catalog()))
      .get("/rules", async (c) => c.json({ items: await core.automation.listRules() }))
      .post("/rules", validate("json", z.record(z.string(), z.unknown())), async (c) =>
        c.json(await core.automation.createRule(c.req.valid("json"), mutation(c, core)), 201),
      )
      .get("/rules/:id", validate("param", idParam), async (c) =>
        c.json(await core.automation.getRule(c.req.valid("param").id)),
      )
      .put(
        "/rules/:id",
        validate("param", idParam),
        validate("json", z.record(z.string(), z.unknown())),
        async (c) =>
          c.json(
            await core.automation.updateRule(
              c.req.valid("param").id,
              c.req.valid("json"),
              mutation(c, core),
            ),
          ),
      )
      .patch(
        "/rules/:id/enabled",
        validate("param", idParam),
        validate("json", z.object({ enabled: z.boolean() })),
        async (c) =>
          c.json(
            await core.automation.setEnabled(
              c.req.valid("param").id,
              c.req.valid("json").enabled,
              mutation(c, core),
            ),
          ),
      )
      .delete("/rules/:id", validate("param", idParam), async (c) => {
        await core.automation.deleteRule(c.req.valid("param").id, mutation(c, core));
        return c.json({ ok: true });
      })
      .post("/rules/:id/run", validate("param", idParam), async (c) =>
        c.json(await core.automation.runNow(c.req.valid("param").id, mutation(c, core))),
      )
      // 시크릿은 이 응답에서 한 번만 보여 준다 (재인증)
      .post("/rules/:id/webhook-secret", validate("param", idParam), async (c) =>
        c.json(
          await core.automation.issueWebhookSecret(c.req.valid("param").id, mutation(c, core)),
        ),
      )
      .post(
        "/dry-run",
        validate(
          "json",
          z.object({
            rule: z.record(z.string(), z.unknown()),
            event: z.record(z.string(), z.unknown()).optional(),
          }),
        ),
        async (c) => {
          const b = c.req.valid("json");
          return c.json(
            await core.automation.dryRun(b.rule, b.event === undefined ? {} : { event: b.event }),
          );
        },
      )
      .get(
        "/runs",
        validate(
          "query",
          z.object({
            ruleId: z.uuid().optional(),
            status: z.enum(RUN_STATUSES).optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          }),
        ),
        async (c) => {
          const q = c.req.valid("query");
          return c.json({
            items: await core.automation.listRuns({
              limit: q.limit,
              ...(q.ruleId === undefined ? {} : { ruleId: q.ruleId }),
              ...(q.status === undefined ? {} : { status: q.status }),
            }),
          });
        },
      )
      .get("/runs/:id", validate("param", idParam), async (c) =>
        c.json(await core.automation.getRun(c.req.valid("param").id)),
      )
      .post(
        "/runs/:id/decide",
        validate("param", idParam),
        validate("json", z.object({ approved: z.boolean() })),
        async (c) => {
          const m = mutation(c, core);
          await core.automation.decide(c.req.valid("param").id, {
            approved: c.req.valid("json").approved,
            via: "app",
            reauthed: m.reauthed,
            req: m.req,
          });
          return c.json({ ok: true });
        },
      )
      .post("/runs/:id/stop", validate("param", idParam), async (c) => {
        await core.automation.stopRun(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      // 웹훅 보내기 대상 (ADR 056). 🔒 만들기/고치기는 서비스가 재인증을 요구한다. URL/토큰은 응답에 없다
      .get("/destinations", async (c) =>
        c.json({ items: await core.automationDestinations.list() }),
      )
      .post("/destinations", validate("json", z.record(z.string(), z.unknown())), async (c) =>
        c.json(
          await core.automationDestinations.create(c.req.valid("json"), mutation(c, core)),
          201,
        ),
      )
      .put(
        "/destinations/:id",
        validate("param", idParam),
        validate("json", z.record(z.string(), z.unknown())),
        async (c) =>
          c.json(
            await core.automationDestinations.update(
              c.req.valid("param").id,
              c.req.valid("json"),
              mutation(c, core),
            ),
          ),
      )
      .delete("/destinations/:id", validate("param", idParam), async (c) => {
        await core.automationDestinations.remove(c.req.valid("param").id, mutation(c, core));
        return c.json({ ok: true });
      })
      .post("/destinations/:id/test", validate("param", idParam), async (c) =>
        c.json(await core.automationDestinations.test(c.req.valid("param").id, mutation(c, core))),
      )
  );
}
