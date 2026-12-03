import { onModuleError, validate } from "@desk/module-files/http";
import type { ModuleContext } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import { eventInputSchema, eventPatchSchema, icsSubscriptionSchema } from "../shared/types.ts";
import { CalendarError, type CalendarService } from "./service.ts";

// 캘린더 API (`/api/modules/calendar/*`, T3.22, T3.23). 입력은 전부 zod로 검증한다.

const CODE: Record<CalendarError["code"], ErrorCode> = {
  not_found: ErrorCode.NotFound,
  read_only: ErrorCode.Forbidden,
  invalid: ErrorCode.ValidationFailed,
  conflict: ErrorCode.Conflict,
  unavailable: ErrorCode.Unavailable,
  reauth: ErrorCode.Conflict,
};

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CalendarError) throw new AppError(CODE[err.code], err.message);
    throw err;
  }
}

const MAX_RANGE_MS = 400 * 86_400_000;
const idParams = z.object({
  calId: z.string().regex(/^[0-9a-f]{16}$/),
  uid: z.string().min(1).max(600),
});

export function createCalendarApp(ctx: ModuleContext, svc: CalendarService) {
  const app = new Hono()
    .get(
      "/events",
      validate(
        "query",
        z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }),
      ),
      async (c) => {
        const q = c.req.valid("query");
        const from = Date.parse(q.from);
        const to = Date.parse(q.to);
        if (!(to > from) || to - from > MAX_RANGE_MS)
          throw new AppError(ErrorCode.ValidationFailed, "조회 범위는 400일 이내여야 합니다");
        return c.json(await svc.list(from, to));
      },
    )
    .get("/calendars", async (c) => c.json({ items: await svc.calendarInfos() }))
    .post("/sync", async (c) => {
      const res = await svc.syncAll({ force: true });
      return c.json({ ...res, items: await svc.calendarInfos() });
    })
    .post("/events", validate("json", eventInputSchema), async (c) => {
      const e = await guard(() => svc.create(c.req.valid("json")));
      await ctx.audit({ action: "event.create", target: e.uid });
      return c.json({ uid: e.uid, calendarId: c.req.valid("json").calendarId });
    })
    .patch(
      "/events/:calId/:uid",
      validate("param", idParams),
      validate("json", eventPatchSchema),
      async (c) => {
        const { calId, uid } = c.req.valid("param");
        const e = await guard(() => svc.update(calId, uid, c.req.valid("json")));
        return c.json({ uid: e.uid });
      },
    )
    .delete(
      "/events/:calId/:uid",
      validate("param", idParams),
      validate(
        "query",
        z.object({
          scope: z.enum(["series", "occurrence"]).default("series"),
          recurrenceId: z.string().max(40).optional(),
        }),
      ),
      async (c) => {
        const { calId, uid } = c.req.valid("param");
        const q = c.req.valid("query");
        await guard(() => svc.remove(calId, uid, q.scope, q.recurrenceId ?? null));
        await ctx.audit({ action: "event.delete", target: uid, meta: { scope: q.scope } });
        return c.json({ ok: true });
      },
    )
    .patch(
      "/calendars/:id",
      validate("param", z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) })),
      validate(
        "json",
        z.object({
          color: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/)
            .optional(),
          visible: z.boolean().optional(),
        }),
      ),
      async (c) => {
        const b = c.req.valid("json");
        await guard(() =>
          svc.patchCalendar(c.req.valid("param").id, {
            ...(b.color === undefined ? {} : { color: b.color }),
            ...(b.visible === undefined ? {} : { visible: b.visible }),
          }),
        );
        return c.json({ ok: true });
      },
    )
    .post("/subscriptions", validate("json", icsSubscriptionSchema), async (c) => {
      const b = c.req.valid("json");
      const cal = await guard(() => svc.addSubscription(b));
      await ctx.audit({ action: "subscription.add", target: b.url.slice(0, 200) });
      return c.json({ calendarId: cal?.id ?? null, lastError: cal?.lastError ?? null });
    })
    .delete(
      "/subscriptions/:id",
      validate("param", z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) })),
      async (c) => {
        await guard(() => svc.removeSubscription(c.req.valid("param").id));
        return c.json({ ok: true });
      },
    );
  app.onError(onModuleError((err) => ctx.logger.error({ err }, "calendar request failed")));
  return app;
}
