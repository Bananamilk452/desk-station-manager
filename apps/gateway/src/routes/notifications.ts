import { eq, schema } from "@desk/db";
import { AppError, ErrorCode, notificationChannelSchema } from "@desk/shared";
import { QUALIFIED_ID_PATTERN } from "@desk/module-sdk";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";
import type { BusEvent } from "../notifications/bus.ts";
import { isValidPushEndpoint } from "../notifications/policy.ts";

// 알림 API (T1.53~T1.59)

const HEARTBEAT_MS = 20_000;
const idParam = z.object({ id: z.uuid() });

export function notificationRoutes(core: Core) {
  return (
    new Hono<AppEnv>()
      // SSE 채널 (T1.53)
      .get("/stream", (c) => {
        const session = requireSession(c);
        return streamSSE(c, async (stream) => {
          const queue: BusEvent[] = [];
          let wake: (() => void) | null = null;
          const connId = core.bus.connect(
            session.id,
            (e) => {
              queue.push(e);
              wake?.();
            },
            c.req.query("active") !== "0",
          );
          const state = { closed: false };
          stream.onAbort(() => {
            state.closed = true;
            core.bus.disconnect(connId);
            wake?.();
          });
          await stream.writeSSE({ event: "ready", data: JSON.stringify({ connectionId: connId }) });
          while (!state.closed) {
            const next = queue.shift();
            if (next !== undefined) {
              await stream.writeSSE({ event: next.event, data: JSON.stringify(next.data) });
              if (next.event === "logout") break;
              continue;
            }
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, HEARTBEAT_MS);
              wake = () => {
                clearTimeout(t);
                resolve();
              };
            });
            wake = null;
            if (queue.length === 0 && !state.closed) await stream.write(": ping\n\n");
          }
          core.bus.disconnect(connId);
        });
      })
      .post(
        "/presence",
        validate("json", z.object({ connectionId: z.string().max(64), active: z.boolean() })),
        (c) => {
          const session = requireSession(c);
          const body = c.req.valid("json");
          return c.json({ ok: core.bus.setActive(body.connectionId, session.id, body.active) });
        },
      )

      // 알림 센터 (T1.54)
      .get(
        "/",
        validate(
          "query",
          z.object({
            filter: z.enum(["all", "unread"]).default("all"),
            category: z.string().regex(QUALIFIED_ID_PATTERN).optional(),
            cursor: z.string().max(100).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(50),
          }),
        ),
        async (c) => {
          const q = c.req.valid("query");
          return c.json(
            await core.notifications.list({
              unreadOnly: q.filter === "unread",
              limit: q.limit,
              ...(q.category === undefined ? {} : { category: q.category }),
              ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
            }),
          );
        },
      )
      .post("/read-all", async (c) => c.json({ updated: await core.notifications.markAllRead() }))
      .delete("/read", async (c) => c.json({ deleted: await core.notifications.removeRead() }))
      .post("/:id/read", validate("param", idParam), async (c) => {
        await core.notifications.markRead(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      .delete("/:id", validate("param", idParam), async (c) => {
        if (!(await core.notifications.remove(c.req.valid("param").id))) {
          throw new AppError(ErrorCode.NotFound, "알림을 찾을 수 없습니다");
        }
        return c.json({ ok: true });
      })
      .post(
        "/:id/actions/:actionId",
        validate(
          "param",
          idParam.extend({ actionId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/) }),
        ),
        async (c) => {
          const { id, actionId } = c.req.valid("param");
          await core.notifications.runAction(id, actionId);
          await core.audit.record({
            action: "notifications.action",
            target: `${id}:${actionId}`,
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
          });
          return c.json({ ok: true });
        },
      )

      // 카테고리별 설정 (T1.52)
      .get("/prefs", async (c) => {
        const alwaysBoth = (await core.settings.getValues("notifications"))["alwaysBoth"] === true;
        return c.json(await core.notifications.getPrefs(alwaysBoth));
      })
      .put(
        "/prefs/:category",
        validate("param", z.object({ category: z.string().regex(QUALIFIED_ID_PATTERN) })),
        validate("json", z.object({ enabled: z.boolean(), channel: notificationChannelSchema })),
        async (c) => {
          const { category } = c.req.valid("param");
          const body = c.req.valid("json");
          await core.notifications.setPref(category, body.enabled, body.channel);
          return c.json({ ok: true });
        },
      )

      // 테스트 알림 (T1.59)
      .post(
        "/test",
        validate("json", z.object({ channel: z.enum(["toast", "push", "both"]).default("both") })),
        async (c) => {
          const { channel } = c.req.valid("json");
          const result = await core.notifications.notify(
            {
              category: "notifications.test",
              title: "테스트 알림",
              body: `채널: ${channel} · ${new Date().toLocaleTimeString("ko-KR")}`,
              severity: "success",
              link: "/app/settings?tab=notifications",
              actions: [{ id: "ok", title: "확인" }],
            },
            { channel },
          );
          return c.json(result);
        },
      )

      // Web Push 구독 (T1.56)
      .get("/push/subscriptions", async (c) => {
        const rows = await core.db.select().from(schema.pushSubscriptions);
        return c.json({
          publicKey: core.keys.vapid.publicKey,
          items: rows.map((r) => ({
            id: r.id,
            deviceLabel: r.deviceLabel,
            userAgent: r.userAgent,
            createdAt: r.createdAt.toISOString(),
            lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
            lastFailureAt: r.lastFailureAt?.toISOString() ?? null,
            endpointHost: new URL(r.endpoint).host,
          })),
        });
      })
      .post(
        "/push/subscriptions",
        validate(
          "json",
          z.object({
            endpoint: z
              .string()
              .max(2048)
              .refine(isValidPushEndpoint, "지원하지 않는 Push 엔드포인트입니다"),
            keys: z.object({
              p256dh: z.string().regex(/^[A-Za-z0-9_-]{40,200}={0,2}$/),
              auth: z.string().regex(/^[A-Za-z0-9_-]{8,64}={0,2}$/),
            }),
            deviceLabel: z.string().max(64).optional(),
          }),
        ),
        async (c) => {
          const body = c.req.valid("json");
          const session = requireSession(c);
          const values = {
            endpoint: body.endpoint,
            p256dh: body.keys.p256dh,
            auth: body.keys.auth,
            deviceLabel: body.deviceLabel ?? null,
            userAgent: c.var.req.userAgent,
            sessionId: session.id,
          };
          const [row] = await core.db
            .insert(schema.pushSubscriptions)
            .values(values)
            .onConflictDoUpdate({ target: schema.pushSubscriptions.endpoint, set: values })
            .returning({ id: schema.pushSubscriptions.id });
          await core.audit.record({
            action: "notifications.push.subscribe",
            req: c.var.req,
            sessionId: session.id,
            target: new URL(body.endpoint).host,
          });
          return c.json({ id: row?.id ?? null });
        },
      )
      .post(
        "/push/unsubscribe",
        validate("json", z.object({ endpoint: z.string().max(2048) })),
        async (c) => {
          await core.db
            .delete(schema.pushSubscriptions)
            .where(eq(schema.pushSubscriptions.endpoint, c.req.valid("json").endpoint));
          return c.json({ ok: true });
        },
      )
      .delete("/push/subscriptions/:id", validate("param", idParam), async (c) => {
        const res = await core.db
          .delete(schema.pushSubscriptions)
          .where(eq(schema.pushSubscriptions.id, c.req.valid("param").id))
          .returning({ id: schema.pushSubscriptions.id });
        if (res.length === 0) throw new AppError(ErrorCode.NotFound, "구독을 찾을 수 없습니다");
        return c.json({ ok: true });
      })
  );
}
