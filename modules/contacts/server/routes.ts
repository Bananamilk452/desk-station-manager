import { onModuleError, validate } from "@desk/module-files/http";
import type { ModuleContext } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import { contactInputSchema, importCommitSchema } from "../shared/types.ts";
import { ContactsError, type ContactsService } from "./service.ts";

// 연락처 API (`/api/modules/contacts/*`, T3.27~T3.33)

const CODE: Record<ContactsError["code"], ErrorCode> = {
  not_found: ErrorCode.NotFound,
  invalid: ErrorCode.ValidationFailed,
  conflict: ErrorCode.Conflict,
  unavailable: ErrorCode.Unavailable,
  reauth: ErrorCode.Conflict,
};

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ContactsError) throw new AppError(CODE[err.code], err.message);
    throw err;
  }
}

const uidParam = z.object({ uid: z.string().min(1).max(600) });
const MAX_IMPORT_TEXT = 20 * 1024 * 1024;

export function createContactsApp(ctx: ModuleContext, svc: ContactsService) {
  const app = new Hono()
    .get("/contacts", async (c) => c.json({ items: await guard(() => svc.list()) }))
    .post("/sync", async (c) => {
      await guard(() => svc.sync(true));
      return c.json({ items: await guard(() => svc.list()) });
    })
    .get("/contacts/:uid", validate("param", uidParam), async (c) =>
      c.json(await guard(() => svc.get(c.req.valid("param").uid))),
    )
    .post("/contacts", validate("json", contactInputSchema), async (c) => {
      const created = await guard(() => svc.create(c.req.valid("json")));
      await ctx.audit({ action: "contact.create", target: created.uid });
      return c.json(created);
    })
    .put(
      "/contacts/:uid",
      validate("param", uidParam),
      validate("json", contactInputSchema),
      async (c) => {
        const { uid } = c.req.valid("param");
        return c.json(await guard(() => svc.update(uid, c.req.valid("json"))));
      },
    )
    .delete("/contacts/:uid", validate("param", uidParam), async (c) => {
      const { uid } = c.req.valid("param");
      await guard(() => svc.remove(uid));
      await ctx.audit({ action: "contact.delete", target: uid });
      return c.json({ ok: true });
    })
    // 다른 모듈/화면용 자동완성 (메일 받는 사람, 일정 참석자, 스포트라이트 @)
    .get(
      "/lookup",
      validate(
        "query",
        z.object({
          q: z.string().max(100),
          limit: z.coerce.number().int().min(1).max(50).default(10),
        }),
      ),
      async (c) => {
        const q = c.req.valid("query");
        return c.json({ items: await guard(() => svc.lookup(q.q, q.limit)) });
      },
    )
    .post(
      "/import/preview",
      validate(
        "json",
        z.discriminatedUnion("format", [
          z.object({ format: z.literal("vcf"), text: z.string().max(MAX_IMPORT_TEXT) }),
          z.object({ format: z.literal("csv"), text: z.string().max(MAX_IMPORT_TEXT) }),
          z.object({ format: z.literal("google"), accountId: z.uuid() }),
          z.object({ format: z.literal("carddav"), accountId: z.uuid() }),
        ]),
      ),
      async (c) => {
        const b = c.req.valid("json");
        const payload = "text" in b ? { text: b.text } : { accountId: b.accountId };
        return c.json(await guard(() => svc.preview(b.format, payload)));
      },
    )
    .post("/import/commit", validate("json", importCommitSchema), async (c) => {
      const res = await guard(() => svc.commit(c.req.valid("json").items));
      await ctx.audit({ action: "contact.import", meta: res });
      return c.json(res);
    })
    .get("/duplicates", async (c) => c.json({ groups: await guard(() => svc.duplicates()) }))
    .post(
      "/merge",
      validate("json", z.object({ uids: z.array(z.string().min(1).max(600)).min(2).max(20) })),
      async (c) => {
        const merged = await guard(() => svc.mergeUids(c.req.valid("json").uids));
        await ctx.audit({
          action: "contact.merge",
          target: merged.uid,
          meta: { count: c.req.valid("json").uids.length },
        });
        return c.json(merged);
      },
    );
  app.onError(onModuleError((err) => ctx.logger.error({ err }, "contacts request failed")));
  return app;
}
