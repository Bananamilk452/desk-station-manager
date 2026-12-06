import { KDE_DEVICE_ID, KDE_NOTIFICATION_ID, phoneAddressSchema } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// 폰 연결 API (T8.6~T8.11) 🔒. 주소 등록/페어링 요청·수락은 재인증, 파일 보내기·클립보드·연락처는 감사 로그.

const idParam = z.object({ id: z.string().regex(KDE_DEVICE_ID) });

export function kdeconnectRoutes(core: Core) {
  const k = core.kdeconnect;
  return (
    new Hono<AppEnv>()
      .get("/status", async (c) => c.json(await k.status()))
      .put(
        "/addresses",
        requireReauth(core),
        validate("json", z.object({ addresses: z.array(phoneAddressSchema).max(8) })),
        async (c) => {
          const list = [...new Set(c.req.valid("json").addresses)];
          await k.setAddresses(list, c.var.req);
          return c.json({ ok: true });
        },
      )
      .put(
        "/name",
        validate(
          "json",
          z.object({
            name: z
              .string()
              .trim()
              .min(1)
              .max(32)
              .refine((v) => !/["',;:.!?()[\]<>]/.test(v), "이름에 쓸 수 없는 글자가 있습니다"),
          }),
        ),
        async (c) => {
          await k.setName(c.req.valid("json").name, c.var.req);
          return c.json({ ok: true });
        },
      )
      .post("/refresh", async (c) => {
        await k.refresh();
        return c.json({ ok: true });
      })
      // 페어링을 맺는 동작은 재인증 (폰이 알림/파일을 보내고 받을 수 있게 된다). 거절/해제는 권한을 줄이므로 바로
      .post("/devices/:id/pair", validate("param", idParam), requireReauth(core), async (c) => {
        await k.pair(c.req.valid("param").id, "request", c.var.req);
        return c.json({ ok: true });
      })
      .post("/devices/:id/accept", validate("param", idParam), requireReauth(core), async (c) => {
        await k.pair(c.req.valid("param").id, "accept", c.var.req);
        return c.json({ ok: true });
      })
      .post("/devices/:id/reject", validate("param", idParam), async (c) => {
        await k.pair(c.req.valid("param").id, "reject", c.var.req);
        return c.json({ ok: true });
      })
      .post("/devices/:id/unpair", validate("param", idParam), async (c) => {
        await k.pair(c.req.valid("param").id, "unpair", c.var.req);
        return c.json({ ok: true });
      })
      .post("/devices/:id/ping", validate("param", idParam), async (c) => {
        await k.ping(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      .post(
        "/devices/:id/notifications/:nid/dismiss",
        validate(
          "param",
          z.object({
            id: z.string().regex(KDE_DEVICE_ID),
            nid: z.string().regex(KDE_NOTIFICATION_ID),
          }),
        ),
        async (c) => {
          const p = c.req.valid("param");
          await k.dismiss(p.id, p.nid);
          return c.json({ ok: true });
        },
      )
      .post(
        "/devices/:id/share",
        validate("param", idParam),
        validate("json", z.object({ path: z.string().min(1).max(4096) })),
        async (c) =>
          c.json(await k.share(c.req.valid("param").id, c.req.valid("json").path, c.var.req)),
      )
      .post(
        "/devices/:id/clipboard",
        validate("param", idParam),
        validate("json", z.object({ text: z.string().min(1).max(1_000_000) })),
        async (c) => {
          await k.sendClipboard(c.req.valid("param").id, c.req.valid("json").text, c.var.req);
          return c.json({ ok: true });
        },
      )
      .post("/devices/:id/contacts", validate("param", idParam), async (c) =>
        c.json(await k.contacts(c.req.valid("param").id, c.var.req)),
      )
  );
}
