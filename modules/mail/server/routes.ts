import { onModuleError, validate } from "@desk/module-files/http";
import type { ModuleContext } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import {
  actionInputSchema,
  draftCreateSchema,
  draftPatchSchema,
  identityInputSchema,
} from "../shared/types.ts";
import type { DraftService } from "./drafts.ts";
import { MAX_ATTACHMENT_BYTES } from "./drafts.ts";
import { contentDisposition, MailIdError, safeDownloadType } from "./ids.ts";
import type { IdentityService } from "./identities.ts";
import { ProxyError } from "./proxy.ts";
import { MailError, type MailService } from "./service.ts";

// 메일 API (`/api/modules/mail/*`). 입력은 전부 zod로 검증한다 (SPEC 10절 3항).

const CODE: Record<MailError["code"], ErrorCode> = {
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
    if (err instanceof MailError) throw new AppError(CODE[err.code], err.message);
    if (err instanceof MailIdError) throw new AppError(ErrorCode.ValidationFailed, err.message);
    throw err;
  }
}

const idParam = z.object({ id: z.uuid() });
const flag = z.enum(["1", "0"]).optional();

export function createMailApp(
  ctx: ModuleContext,
  svc: MailService,
  ids: IdentityService,
  drafts: DraftService,
) {
  const app = new Hono()
    // ── 계정/폴더/동기화 ──
    .get("/accounts", async (c) => c.json(await svc.overview()))
    .post("/sync", validate("json", z.object({ accountId: z.uuid().optional() })), async (c) => {
      const { accountId } = c.req.valid("json");
      const errors: string[] = [];
      if (accountId === undefined) errors.push(...(await svc.syncAll()).errors);
      else {
        const account = await guard(() => svc.account(accountId));
        await svc.syncOne(account).catch((err: unknown) => {
          errors.push(err instanceof Error ? err.message.slice(0, 300) : "동기화 실패");
        });
      }
      return c.json({ ...(await svc.overview()), errors });
    })
    // ── 메시지 ──
    .get(
      "/messages",
      validate(
        "query",
        z.object({
          view: z.literal("unified").optional(),
          folderId: z.uuid().optional(),
          accountId: z.uuid().optional(),
          cursor: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          unread: flag,
          flagged: flag,
          q: z.string().max(200).optional(),
        }),
      ),
      async (c) => {
        const q = c.req.valid("query");
        return c.json(
          await guard(() =>
            svc.list({
              view: q.view,
              folderId: q.folderId,
              accountId: q.accountId,
              cursor: q.cursor,
              limit: q.limit,
              unread: q.unread === "1" ? true : undefined,
              flagged: q.flagged === "1" ? true : undefined,
              q: q.q,
            }),
          ),
        );
      },
    )
    .get(
      "/messages/:id",
      validate("param", idParam),
      validate("query", z.object({ remote: flag })),
      async (c) => {
        const { id } = c.req.valid("param");
        return c.json(await guard(() => svc.detail(id, c.req.valid("query").remote === "1")));
      },
    )
    .get(
      "/messages/:id/attachments/:index",
      validate(
        "param",
        z.object({ id: z.uuid(), index: z.coerce.number().int().min(0).max(1000) }),
      ),
      async (c) => {
        const { id, index } = c.req.valid("param");
        const a = await guard(() => svc.attachment(id, index));
        return c.body(new Uint8Array(a.content), 200, {
          "content-type": safeDownloadType(a.contentType),
          "content-disposition": contentDisposition(a.filename, "attachment"),
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        });
      },
    )
    .post("/messages/actions", validate("json", actionInputSchema), async (c) => {
      return c.json(await guard(() => svc.act(c.req.valid("json"))));
    })
    // ── 원격 이미지 프록시 (ADR 024) ──
    .get(
      "/proxy",
      validate(
        "query",
        z.object({ u: z.string().min(8).max(4000), s: z.string().min(10).max(100) }),
      ),
      async (c) => {
        const { u, s } = c.req.valid("query");
        try {
          const img = await guard(() => svc.proxyImage(u, s));
          return c.body(new Uint8Array(img.body), 200, {
            "content-type": img.contentType,
            "cache-control": "private, max-age=86400",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
          });
        } catch (err) {
          if (err instanceof ProxyError) return c.body(null, err.status === 403 ? 403 : 502);
          throw err;
        }
      },
    )
    // ── 발신 신원 (T4.15, T4.16) ──
    .get("/identities", async (c) => c.json(await ids.list()))
    .post("/identities", validate("json", identityInputSchema), async (c) => {
      const r = await guard(() => ids.create(c.req.valid("json")));
      await ctx.audit({ action: "identity.create", target: r.address });
      return c.json({ id: r.id });
    })
    .patch(
      "/identities/:id",
      validate("param", idParam),
      validate("json", identityInputSchema),
      async (c) => {
        const r = await guard(() => ids.update(c.req.valid("param").id, c.req.valid("json")));
        await ctx.audit({ action: "identity.update", target: r.address });
        return c.json({ id: r.id });
      },
    )
    .delete("/identities/:id", validate("param", idParam), async (c) => {
      await guard(() => ids.remove(c.req.valid("param").id));
      await ctx.audit({ action: "identity.delete", target: c.req.valid("param").id });
      return c.json({ ok: true });
    })
    .post(
      "/identities/import-gmail",
      validate("json", z.object({ accountId: z.uuid() })),
      async (c) => c.json(await guard(() => ids.importGmail(c.req.valid("json").accountId))),
    )
    // ── 초안/발송 (T4.8~T4.10) ──
    .get("/drafts", async (c) => c.json({ items: await drafts.list() }))
    .post("/drafts", validate("json", draftCreateSchema), async (c) => {
      return c.json(await guard(() => drafts.create(c.req.valid("json"))));
    })
    .get("/drafts/:id", validate("param", idParam), async (c) =>
      c.json(await guard(() => drafts.get(c.req.valid("param").id))),
    )
    .patch(
      "/drafts/:id",
      validate("param", idParam),
      validate("json", draftPatchSchema),
      async (c) =>
        c.json(await guard(() => drafts.patch(c.req.valid("param").id, c.req.valid("json")))),
    )
    .delete("/drafts/:id", validate("param", idParam), async (c) => {
      await guard(() => drafts.remove(c.req.valid("param").id));
      return c.json({ ok: true });
    })
    .post(
      "/drafts/:id/attachments",
      validate("param", idParam),
      validate(
        "header",
        z.object({
          "x-file-name": z.string().min(1).max(1000),
          "content-type": z.string().max(200).optional(),
          "content-length": z.coerce.number().int().min(0).max(MAX_ATTACHMENT_BYTES).optional(),
        }),
      ),
      async (c) => {
        const h = c.req.valid("header");
        const body = Buffer.from(await c.req.arrayBuffer());
        if (body.length > MAX_ATTACHMENT_BYTES)
          throw new AppError(ErrorCode.ValidationFailed, "첨부는 25MB까지 넣을 수 있습니다");
        let name: string;
        try {
          name = decodeURIComponent(h["x-file-name"]);
        } catch {
          throw new AppError(ErrorCode.ValidationFailed, "파일 이름 형식 오류");
        }
        return c.json(
          await guard(() =>
            drafts.addUpload(
              c.req.valid("param").id,
              name,
              h["content-type"] ?? "application/octet-stream",
              body,
            ),
          ),
        );
      },
    )
    .post(
      "/drafts/:id/attachments/file",
      validate("param", idParam),
      validate("json", z.object({ path: z.string().min(1).max(4096) })),
      async (c) =>
        c.json(
          await guard(() => drafts.addFile(c.req.valid("param").id, c.req.valid("json").path)),
        ),
    )
    .delete(
      "/drafts/:id/attachments/:attId",
      validate("param", z.object({ id: z.uuid(), attId: z.uuid() })),
      async (c) => {
        const p = c.req.valid("param");
        return c.json(await guard(() => drafts.removeAttachment(p.id, p.attId)));
      },
    )
    // 발송은 되돌릴 수 없으므로 confirm: true가 있어야 한다 (SPEC 10절 8항)
    .post(
      "/drafts/:id/send",
      validate("param", idParam),
      validate("json", z.object({ confirm: z.literal(true) })),
      async (c) => c.json(await guard(() => drafts.send(c.req.valid("param").id))),
    );
  app.onError(onModuleError((err) => ctx.logger.error({ err }, "mail request failed")));
  return app;
}
