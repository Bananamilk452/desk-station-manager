import { contentHeaders } from "@desk/module-files/download";
import { previewKindOf } from "@desk/module-files/shared/kinds";
import { baseName } from "@desk/module-files/shared/paths";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";
import { toWebStream } from "@desk/module-files/streams";

// 버전 히스토리 API (T11.9~T11.11). 경로는 조회 키로만 쓰고(정규화), 디스크에 닿는 복원은 서비스가 다시 검증한다.

const idParam = z.object({ id: z.uuid() });
const pathQuery = z.object({ path: z.string().min(1).max(4096) });
const flag = z
  .enum(["0", "1", "true", "false"])
  .optional()
  .transform((v) => v === "1" || v === "true");

export function versionRoutes(core: Core) {
  const audit = (c: { var: AppEnv["Variables"] }, action: string, target?: string) =>
    core.audit.record({
      action,
      ...(target === undefined ? {} : { target }),
      req: c.var.req,
      sessionId: c.var.session?.id ?? null,
    });
  return (
    new Hono<AppEnv>()
      .get("/", validate("query", pathQuery), async (c) =>
        c.json(await core.versions.list(c.req.valid("query").path)),
      )
      .get("/deleted", async (c) => c.json(await core.versions.deleted()))
      .get("/usage", async (c) => c.json(await core.versions.usage()))
      .get("/:id", validate("param", idParam), async (c) =>
        c.json(await core.versions.get(c.req.valid("param").id)),
      )
      .get("/:id/text", validate("param", idParam), async (c) =>
        c.json(await core.versions.text(c.req.valid("param").id)),
      )
      .get(
        "/:id/raw",
        validate("param", idParam),
        validate("query", z.object({ download: flag })),
        async (c) => {
          const { version, stream } = await core.versions.open(c.req.valid("param").id);
          const name = baseName(version.path);
          const kind = previewKindOf(name);
          return c.body(toWebStream(stream), 200, {
            ...contentHeaders(name, {
              download: c.req.valid("query").download,
              textLike: kind === "text" || kind === "code" || kind === "markdown",
            }),
            "Content-Length": String(version.size),
            "Cache-Control": "private, no-store",
          });
        },
      )
      .post(
        "/:id/restore",
        validate("param", idParam),
        validate(
          "json",
          z.object({
            etag: z.string().max(64).nullable(),
            asCopy: z.boolean().default(false),
          }),
        ),
        async (c) => {
          const b = c.req.valid("json");
          return c.json(await core.versions.restore(c.req.valid("param").id, b));
        },
      )
      // 폴더별 끄기 (T11.7). 끄는 것도 켜는 것도 재인증 없이 (기록 범위만 바뀐다)
      .put(
        "/folder",
        validate("json", z.object({ path: z.string().min(1).max(4096), disabled: z.boolean() })),
        async (c) => {
          const b = c.req.valid("json");
          const s = await core.versions.setFolderDisabled(b.path, b.disabled);
          await audit(c, b.disabled ? "versions.folder.disable" : "versions.folder.enable", b.path);
          return c.json({ disabledFolders: s.disabledFolders });
        },
      )
      .post("/prune", async (c) => {
        const r = await core.versions.prune();
        await audit(c, "versions.prune");
        return c.json(r);
      })
      // 🔒 저장소 비우기는 되돌릴 수 없어 재인증 (T11.11)
      .delete("/", requireReauth(core), async (c) => {
        const r = await core.versions.purge();
        await core.audit.record({
          action: "versions.purge",
          req: c.var.req,
          sessionId: c.var.session?.id ?? null,
          meta: r,
        });
        return c.json(r);
      })
  );
}
