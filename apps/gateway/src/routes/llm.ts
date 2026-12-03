import { llmSettingsSchema, priceInputSchema } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";
import { providerCreateSchema } from "../llm/service.ts";

// llm 코어 API (T6.10~T6.13). provider 키를 넣거나 바꾸거나 지우는 동작은 재인증이 필요하다 (계정 설정과 같은 등급).

const idParam = z.object({ id: z.uuid() });

export function llmRoutes(core: Core) {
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

  return new Hono<AppEnv>()
    .get("/", async (c) => c.json(await core.llm.overview()))
    .put("/settings", validate("json", llmSettingsSchema), async (c) => {
      const v = await core.llm.saveSettings(c.req.valid("json"));
      await audit(c, "llm.settings", null, { budget: v.monthlyBudget, block: v.blockOnBudget });
      return c.json(v);
    })
    .post("/providers", requireReauth(core), validate("json", providerCreateSchema), async (c) => {
      const body = c.req.valid("json");
      const id = await core.llm.createProvider(body);
      await audit(c, "llm.provider.create", body.providerId, { fields: Object.keys(body.values) });
      return c.json({ id });
    })
    .patch(
      "/providers/:id",
      requireReauth(core),
      validate("param", idParam),
      validate(
        "json",
        z.object({
          label: z.string().trim().min(1).max(100).optional(),
          enabled: z.boolean().optional(),
          values: z.record(z.string().max(64), z.string().max(32_768)).optional(),
        }),
      ),
      async (c) => {
        const { id } = c.req.valid("param");
        const body = c.req.valid("json");
        await core.llm.updateProvider(id, {
          ...(body.label === undefined ? {} : { label: body.label }),
          ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
          ...(body.values === undefined ? {} : { values: body.values }),
        });
        await audit(c, "llm.provider.update", id, { fields: Object.keys(body.values ?? {}) });
        return c.json({ ok: true });
      },
    )
    .delete("/providers/:id", requireReauth(core), validate("param", idParam), async (c) => {
      const { id } = c.req.valid("param");
      await core.llm.deleteProvider(id);
      await audit(c, "llm.provider.delete", id);
      return c.json({ ok: true });
    })
    .post("/providers/:id/test", validate("param", idParam), async (c) =>
      c.json(await core.llm.testProvider(c.req.valid("param").id)),
    )
    .get("/providers/:id/remote-models", validate("param", idParam), async (c) =>
      c.json({ items: await core.llm.listRemoteModels(c.req.valid("param").id) }),
    )
    .post(
      "/providers/:id/models",
      validate("param", idParam),
      validate(
        "json",
        z.object({
          models: z
            .array(
              z.object({
                modelId: z.string().trim().min(1).max(256),
                label: z.string().max(100).nullable().optional(),
              }),
            )
            .min(1)
            .max(200),
        }),
      ),
      async (c) => {
        await core.llm.addModels(c.req.valid("param").id, c.req.valid("json").models);
        return c.json({ ok: true });
      },
    )
    .delete("/models/:id", validate("param", idParam), async (c) => {
      await core.llm.deleteModel(c.req.valid("param").id);
      return c.json({ ok: true });
    })
    .get("/prices", async (c) => c.json({ items: await core.llm.prices() }))
    .put("/prices", validate("json", priceInputSchema), async (c) => {
      const p = c.req.valid("json");
      await core.llm.upsertPrice(p);
      await audit(c, "llm.price", `${p.providerId}/${p.modelId}`, {
        input: p.input,
        output: p.output,
      });
      return c.json({ ok: true });
    })
    .delete("/prices/:id", validate("param", idParam), async (c) => {
      await core.llm.deletePrice(c.req.valid("param").id);
      return c.json({ ok: true });
    })
    .get(
      "/usage",
      validate("query", z.object({ range: z.enum(["day", "week", "month"]).default("month") })),
      async (c) => {
        const tz = (await core.owner.get())?.timezone ?? "UTC";
        return c.json(await core.llm.usageSummary(c.req.valid("query").range, tz));
      },
    );
}
