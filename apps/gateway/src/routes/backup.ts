import { toWebStream } from "@desk/module-files/streams";
import {
  backupPasswordInputSchema,
  backupTargetInputSchema,
  exportInputSchema,
  fullRestoreInputSchema,
  partialRestoreInputSchema,
} from "@desk/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth, requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// 전체 백업 API (SPEC 7.22, T14.3~T14.9, ADR 054) 🔒
// 저장소 등록/변경/삭제, 백업 암호, 복원, 아카이브 내보내기는 재인증. 자격증명/암호는 응답에 넣지 않는다.

const idParam = z.object({ id: z.uuid() });
const snapParam = z.object({ id: z.uuid(), snapshot: z.string().regex(/^[0-9a-f]{8,64}$/) });

function meta(c: Context<AppEnv>) {
  const s = requireSession(c);
  return { req: c.var.req, sessionId: s.id };
}

export function backupRoutes(core: Core) {
  const reauth = requireReauth(core);
  return (
    new Hono<AppEnv>()
      .get("/status", async (c) => c.json(await core.backup.status()))
      .get("/targets", async (c) => c.json({ items: await core.backup.listTargets() }))
      .post("/targets", reauth, validate("json", backupTargetInputSchema), async (c) =>
        c.json(await core.backup.createTarget(c.req.valid("json"), meta(c)), 201),
      )
      .put(
        "/targets/:id",
        reauth,
        validate("param", idParam),
        validate("json", backupTargetInputSchema),
        async (c) =>
          c.json(
            await core.backup.updateTarget(c.req.valid("param").id, c.req.valid("json"), meta(c)),
          ),
      )
      .delete("/targets/:id", reauth, validate("param", idParam), async (c) => {
        await core.backup.deleteTarget(c.req.valid("param").id, meta(c));
        return c.json({ ok: true });
      })
      .post("/targets/:id/test", validate("param", idParam), async (c) =>
        c.json(await core.backup.testTarget(c.req.valid("param").id)),
      )
      .get("/targets/:id/snapshots", validate("param", idParam), async (c) =>
        c.json({ items: await core.backup.snapshots(c.req.valid("param").id) }),
      )
      .get(
        "/targets/:id/snapshots/:snapshot/ls",
        validate("param", snapParam),
        validate("query", z.object({ path: z.string().max(4096).startsWith("/").default("/") })),
        async (c) => {
          const p = c.req.valid("param");
          return c.json(await core.backup.ls(p.id, p.snapshot, c.req.valid("query").path));
        },
      )
      .post(
        "/targets/:id/restore",
        reauth,
        validate("param", idParam),
        validate("json", partialRestoreInputSchema),
        async (c) =>
          c.json({
            runId: await core.backup.partialRestore(
              c.req.valid("param").id,
              c.req.valid("json"),
              meta(c),
            ),
          }),
      )
      .post(
        "/targets/:id/export",
        reauth,
        validate("param", idParam),
        validate("json", exportInputSchema),
        async (c) =>
          c.json({
            runId: await core.backup.exportArchive(
              c.req.valid("param").id,
              c.req.valid("json"),
              meta(c),
            ),
          }),
      )
      // 전체 복원 (T14.8): 복원 전 자동 백업 → 유지보수 모드 → 복원 → 다시 시작
      .post(
        "/targets/:id/full-restore",
        reauth,
        validate("param", idParam),
        validate("json", fullRestoreInputSchema),
        async (c) => {
          const m = meta(c);
          await core.audit.record({
            action: "backup.full_restore_start",
            target: c.req.valid("param").id,
            req: m.req,
            sessionId: m.sessionId,
            meta: { snapshot: c.req.valid("json").snapshot },
          });
          await core.restore.fromTarget(c.req.valid("param").id, c.req.valid("json").snapshot, m);
          return c.json({ ok: true });
        },
      )
      .get("/restore/status", (c) => c.json(core.maintenance.progress()))
      .put("/password", reauth, validate("json", backupPasswordInputSchema), async (c) => {
        await core.backup.setPassword(c.req.valid("json").password, meta(c));
        return c.json({ ok: true });
      })
      .post("/run", validate("json", z.object({ targetId: z.uuid().optional() })), async (c) => {
        const t = c.req.valid("json").targetId;
        const runId = await core.backup.startBackup({
          trigger: "manual",
          ...(t === undefined ? {} : { targetId: t }),
        });
        await core.audit.record({ action: "backup.run", target: t ?? null, ...meta(c) });
        return c.json({ runId });
      })
      .post("/check", validate("json", z.object({ targetId: z.uuid() })), async (c) => {
        void core.backup.runCheck(c.req.valid("json").targetId).catch(() => undefined);
        return c.json({ ok: true });
      })
      .get(
        "/runs",
        validate("query", z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) })),
        async (c) => c.json({ items: await core.backup.listRuns(c.req.valid("query").limit) }),
      )
      .get("/runs/:id", validate("param", idParam), async (c) =>
        c.json(await core.backup.getRun(c.req.valid("param").id)),
      )
      .get("/runs/:id/download", validate("param", idParam), async (c) => {
        const d = await core.backup.download(c.req.valid("param").id);
        await core.audit.record({
          action: "backup.download",
          target: c.req.valid("param").id,
          ...meta(c),
        });
        const ascii = d.name.replace(/[^A-Za-z0-9._-]/g, "_");
        return c.body(toWebStream(d.stream()), 200, {
          "Content-Type": "application/x-tar",
          "Content-Length": String(d.size),
          "Content-Disposition": `attachment; filename="${ascii}"`,
          "Cache-Control": "no-store",
        });
      })
  );
}
