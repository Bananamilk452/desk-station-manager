import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ModuleContext } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import { previewKindOf } from "../shared/kinds.ts";
import {
  baseName,
  extName,
  isSameOrInside,
  joinPath,
  parentPath,
  RESERVED_DIR,
  validateNewName,
} from "../shared/paths.ts";
import {
  conflictPolicySchema,
  type ConflictPolicy,
  type FileEntry,
  type ListResponse,
  type SmbStatus,
  type StatResponse,
} from "../shared/types.ts";
import { compressTo, extractZip, writeZip } from "./archive.ts";
import { contentHeaders, etagOf, parseRange } from "./download.ts";
import {
  buildEntry,
  copyTree,
  measure,
  moveEntry,
  moveReplacing,
  pathExists,
  resolveConflict,
  walk,
  type CopyProgress,
} from "./fs-utils.ts";
import { onModuleError, validate } from "./http.ts";
import { resolveSafePath } from "./safe-path.ts";
import { toWebStream } from "./streams.ts";
import {
  SMB_MAX_PASSWORD,
  SMB_MIN_PASSWORD,
  SMB_USERNAME_PATTERN,
  type SmbCredentials,
} from "./smb.ts";
import type { TaskHandle, TaskManager } from "./tasks.ts";
import { THUMB_SIZES, type Thumbnailer } from "./thumbs.ts";
import type { Trash } from "./trash.ts";
import type { Uploads } from "./uploads.ts";

// files API (T2.2~T2.12, T2.35). `/api/modules/files/*`에 마운트된다.

export interface FilesSettings {
  trashRetentionDays: number;
  watch: boolean;
  watchPolling: boolean;
  smbPort: number;
}

export interface FilesServices {
  root: string;
  tasks: TaskManager;
  trash: Trash;
  uploads: Uploads;
  thumbs: Thumbnailer;
  smb: SmbCredentials;
  settings: () => Promise<FilesSettings>;
}

const pathSchema = z.string().max(4096);
const pathsSchema = z.array(pathSchema).min(1).max(1000);
const nameSchema = z
  .string()
  .min(1)
  .max(255)
  .transform((v, ctx) => {
    try {
      return validateNewName(v);
    } catch (err) {
      ctx.addIssue({ code: "custom", message: err instanceof Error ? err.message : "잘못된 이름" });
      return z.NEVER;
    }
  });
const flag = z
  .enum(["0", "1", "true", "false"])
  .optional()
  .transform((v) => v === "1" || v === "true");

const FAVORITES_KEY = "favorites";
const favoritesSchema = z.array(z.string().max(4096)).max(50);

function progressOf(h: TaskHandle): CopyProgress {
  return {
    onBytes: (n) => h.addBytes(n),
    onItem: (rel) => h.setCurrent(rel === "" ? null : rel),
    onSkip: () => h.skip(),
  };
}

export function createFilesApp(ctx: ModuleContext, svc: FilesServices) {
  const { root, tasks, trash } = svc;

  const resolveDir = async (p: string) => {
    const r = await resolveSafePath(root, p, { mustExist: true });
    if (!(await stat(r.real)).isDirectory())
      throw new AppError(ErrorCode.BadRequest, "폴더가 아닙니다");
    return r;
  };

  const changed = (dirs: string[]) => {
    if (dirs.length > 0) ctx.publish("changed", { dirs: [...new Set(dirs)], paths: [] });
  };

  /** 버전 기록 (T11.4, ADR 047). 웹 동작은 버전 저장소 문제로 막지 않는다 */
  const version = async (
    virtual: string,
    source: "web" | "upload",
    phase: "before" | "after",
  ): Promise<void> => {
    await ctx.versions
      .capture(virtual, { source, phase })
      .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
  };
  /** gateway를 거친 이동/이름 변경: 히스토리를 따라 옮긴다 (T11.8) */
  const movedHistory = async (from: string, to: string): Promise<void> => {
    await ctx.versions
      .moved(from, to)
      .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version move failed"));
  };

  const startTask = (
    kind: Parameters<TaskManager["start"]>[0],
    title: string,
    run: (h: TaskHandle) => Promise<void>,
  ) =>
    tasks.start(kind, title, run, {
      onFinish: (info) => changed(info.dirs),
    });

  /** 복사/이동 공통: 원본과 대상 검증 */
  const prepareTransfer = async (sources: string[], dest: string, follow: boolean) => {
    const destDir = await resolveDir(dest);
    const items: Array<Awaited<ReturnType<typeof resolveSafePath>>> = [];
    for (const s of sources) {
      const src = await resolveSafePath(root, s, { mustExist: true, follow });
      if (src.virtual === "/")
        throw new AppError(ErrorCode.BadRequest, "루트는 옮기거나 복사할 수 없습니다");
      if (isSameOrInside(src.virtual, destDir.virtual)) {
        throw new AppError(
          ErrorCode.BadRequest,
          `'${baseName(src.virtual)}'을(를) 자기 안으로 옮길 수 없습니다`,
        );
      }
      items.push(src);
    }
    return { destDir, items };
  };

  const transfer = (
    mode: "copy" | "move",
    sources: string[],
    dest: string,
    policy: ConflictPolicy,
  ) =>
    prepareTransfer(sources, dest, mode === "copy").then(({ destDir, items }) =>
      startTask(
        mode,
        `${items.length === 1 ? baseName(items[0]?.virtual ?? "") : `${items.length}개 항목`} ${mode === "copy" ? "복사" : "이동"}`,
        async (h) => {
          h.touchDir(destDir.virtual);
          const m = await measure(
            root,
            items.map((i) => i.real),
            { signal: h.signal },
          );
          h.setTotal(items.length, m.bytes);
          const progress = progressOf(h);
          for (const src of items) {
            h.signal.throwIfAborted();
            const targetVirtual = joinPath(destDir.virtual, baseName(src.virtual));
            const target = await resolveSafePath(root, targetVirtual, { follow: false });
            h.touchDir(parentPath(src.virtual));
            if (target.real === src.real || targetVirtual === src.virtual) {
              // 같은 자리: 복사는 이름 바꾸기 정책만 의미가 있다
              if (mode === "move" || policy !== "rename") {
                h.skip();
                h.addDone(1);
                continue;
              }
            }
            const decided = await resolveConflict(target.real, policy);
            if (decided === null) {
              h.skip();
              h.addDone(1);
              continue;
            }
            const finalVirtual = joinPath(
              destDir.virtual,
              path.basename(decided.dest).normalize("NFC"),
            );
            // 덮어쓰는 대상이 파일이면 지금 내용을 버전으로 남긴다 (T11.4)
            if (decided.replace && (await lstat(decided.dest)).isFile())
              await version(finalVirtual, "web", "before");
            if (mode === "copy") {
              await copyTree(root, src.real, decided.dest, policy, h.signal, progress);
            } else if (decided.replace) {
              await moveReplacing(root, src.real, decided.dest, h.signal, progress);
              await movedHistory(src.virtual, finalVirtual);
            } else {
              await moveEntry(root, src.real, decided.dest, h.signal, progress);
              await movedHistory(src.virtual, finalVirtual);
            }
            h.addDone(1);
          }
          await ctx.audit({ action: mode, target: destDir.virtual, meta: { count: items.length } });
        },
      ),
    );

  const app = new Hono()
    // ── 목록/메타 (T2.2) ──
    .get(
      "/list",
      validate("query", z.object({ path: pathSchema.default("/"), hidden: flag, dirsOnly: flag })),
      async (c) => {
        const q = c.req.valid("query");
        const dir = await resolveDir(q.path);
        const names = await readdir(dir.real);
        const entries: FileEntry[] = [];
        await Promise.all(
          names.map(async (name) => {
            if (dir.virtual === "/" && name.toLowerCase() === RESERVED_DIR) return;
            if (!q.hidden && name.startsWith(".")) return;
            const virtual = joinPath(dir.virtual, name.normalize("NFC"));
            try {
              const e = await buildEntry(root, path.join(dir.real, name), virtual);
              if (q.dirsOnly && e.type !== "dir") return;
              entries.push(e);
            } catch {
              // 목록을 읽는 사이 사라진 항목
            }
          }),
        );
        entries.sort((a, b) =>
          a.type === "dir" && b.type !== "dir"
            ? -1
            : b.type === "dir" && a.type !== "dir"
              ? 1
              : a.name.localeCompare(b.name, "ko", { numeric: true }),
        );
        const body: ListResponse = { path: dir.virtual, entries };
        return c.json(body);
      },
    )
    .get("/stat", validate("query", z.object({ path: pathSchema, measure: flag })), async (c) => {
      const q = c.req.valid("query");
      const r = await resolveSafePath(root, q.path, { mustExist: true, follow: false });
      const ls = await lstat(r.real);
      const entry = await buildEntry(root, r.real, r.virtual, ls);
      const body: StatResponse = {
        ...entry,
        ctime: Math.round(ls.birthtimeMs || ls.ctimeMs),
        mode: (ls.mode & 0o7777).toString(8).padStart(4, "0"),
      };
      if (q.measure && entry.type === "dir" && entry.broken !== true) {
        const followed = await resolveSafePath(root, q.path, { mustExist: true });
        const m = await measure(root, [followed.real], {
          limit: 200_000,
          deadline: Date.now() + 5000,
        });
        body.contents = { files: m.files, dirs: m.dirs - 1, bytes: m.bytes, partial: m.partial };
      }
      return c.json(body);
    })
    .get(
      "/search",
      validate(
        "query",
        z.object({
          path: pathSchema.default("/"),
          q: z.string().min(1).max(200),
          limit: z.coerce.number().int().min(1).max(500).default(200),
        }),
      ),
      async (c) => {
        const q = c.req.valid("query");
        const dir = await resolveDir(q.path);
        const needle = q.q.normalize("NFC").toLowerCase();
        const deadline = Date.now() + 4000;
        const entries: FileEntry[] = [];
        let partial = false;
        for await (const w of walk(root, dir.real, {
          skipNames: dir.virtual === "/" ? new Set([RESERVED_DIR]) : new Set(),
        })) {
          if (w.rel === "") continue;
          const name = w.rel.split("/").at(-1) ?? "";
          if (name.normalize("NFC").toLowerCase().includes(needle)) {
            const virtual = joinPath(dir.virtual, w.rel.normalize("NFC"));
            entries.push(await buildEntry(root, w.real, virtual, w.stats));
            if (entries.length >= q.limit) {
              partial = true;
              break;
            }
          }
          if (Date.now() > deadline) {
            partial = true;
            break;
          }
        }
        return c.json({ path: dir.virtual, entries, partial });
      },
    )

    // ── 다운로드 (T2.3) ──
    .get("/raw", validate("query", z.object({ path: pathSchema, download: flag })), async (c) => {
      const q = c.req.valid("query");
      const r = await resolveSafePath(root, q.path, { mustExist: true });
      const s = await stat(r.real);
      if (!s.isFile()) throw new AppError(ErrorCode.BadRequest, "파일이 아닙니다");
      const name = baseName(r.virtual);
      const etag = etagOf(s.size, s.mtimeMs);
      const kind = previewKindOf(name);
      const headers: Record<string, string> = {
        ...contentHeaders(name, {
          download: q.download,
          textLike: kind === "text" || kind === "code" || kind === "markdown",
        }),
        "Accept-Ranges": "bytes",
        ETag: etag,
        "Last-Modified": s.mtime.toUTCString(),
        "Cache-Control": "private, no-cache",
      };
      if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
      const range = parseRange(c.req.header("range"), s.size);
      if (range.type === "unsatisfiable") {
        return c.body(null, 416, { ...headers, "Content-Range": `bytes */${s.size}` });
      }
      const ifRange = c.req.header("if-range");
      const usePartial = range.type === "partial" && (ifRange === undefined || ifRange === etag);
      if (usePartial) {
        const { start, end } = range;
        const stream = toWebStream(createReadStream(r.real, { start, end }));
        return c.body(stream, 206, {
          ...headers,
          "Content-Length": String(end - start + 1),
          "Content-Range": `bytes ${start}-${end}/${s.size}`,
        });
      }
      if (c.req.method === "HEAD")
        return c.body(null, 200, { ...headers, "Content-Length": String(s.size) });
      const stream = toWebStream(createReadStream(r.real));
      return c.body(stream, 200, { ...headers, "Content-Length": String(s.size) });
    })
    // 폴더/여러 항목 ZIP 다운로드 (T2.10)
    .get(
      "/zip",
      validate("query", z.object({ path: z.union([pathSchema, pathsSchema]) })),
      async (c) => {
        const list = c.req.queries("path") ?? [];
        if (list.length === 0 || list.length > 1000)
          throw new AppError(ErrorCode.BadRequest, "path가 필요합니다");
        const items: Array<{ real: string; name: string }> = [];
        for (const p of list) {
          const r = await resolveSafePath(root, p, { mustExist: true });
          if (r.virtual === "/")
            throw new AppError(ErrorCode.BadRequest, "루트 전체는 받을 수 없습니다");
          items.push({ real: r.real, name: baseName(r.virtual) });
        }
        const zipName = items.length === 1 ? `${items[0]?.name ?? "files"}.zip` : "files.zip";
        const pass = new PassThrough();
        const ctrl = new AbortController();
        c.req.raw.signal.addEventListener("abort", () => ctrl.abort());
        writeZip(root, items, pass, { signal: ctrl.signal }).catch((err: unknown) => {
          ctx.logger.warn({ err: String(err) }, "zip download failed");
          pass.destroy(err instanceof Error ? err : new Error(String(err)));
        });
        return c.body(toWebStream(pass), 200, {
          ...contentHeaders(zipName, { download: true, textLike: false }),
        });
      },
    )

    // ── 썸네일 (T2.9) ──
    .get(
      "/thumb",
      validate(
        "query",
        z.object({
          path: pathSchema,
          size: z.coerce
            .number()
            .int()
            .refine((v) => (THUMB_SIZES as readonly number[]).includes(v))
            .default(256),
        }),
      ),
      async (c) => {
        const q = c.req.valid("query");
        const r = await resolveSafePath(root, q.path, { mustExist: true });
        const s = await stat(r.real);
        const etag = etagOf(s.size, s.mtimeMs + q.size);
        const cache = { ETag: etag, "Cache-Control": "private, max-age=3600" };
        if (c.req.header("if-none-match") === etag) return c.body(null, 304, cache);
        const buf = await svc.thumbs.get(r.real, q.size);
        if (buf === null) throw new AppError(ErrorCode.NotFound, "썸네일을 만들 수 없습니다");
        return c.body(new Uint8Array(buf), 200, { ...cache, "Content-Type": "image/webp" });
      },
    )

    // ── 폴더 생성, 이름 변경, 새 파일 (T2.5) ──
    .post(
      "/mkdir",
      validate(
        "json",
        z.object({ dir: pathSchema, name: nameSchema, parents: z.boolean().default(false) }),
      ),
      async (c) => {
        const body = c.req.valid("json");
        const dir = body.parents
          ? await resolveSafePath(root, body.dir)
          : await resolveDir(body.dir);
        const target = await resolveSafePath(root, joinPath(dir.virtual, body.name), {
          follow: false,
        });
        if (target.exists) {
          if (body.parents && (await stat(target.real)).isDirectory()) {
            return c.json({ entry: await buildEntry(root, target.real, target.virtual) });
          }
          throw new AppError(ErrorCode.Conflict, "같은 이름이 이미 있습니다");
        }
        await mkdir(target.real, { recursive: body.parents });
        changed([dir.virtual]);
        return c.json({ entry: await buildEntry(root, target.real, target.virtual) });
      },
    )
    .post(
      "/new-file",
      validate(
        "json",
        z.object({
          dir: pathSchema,
          name: nameSchema,
          content: z.string().max(1_000_000).default(""),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json");
        const dir = await resolveDir(body.dir);
        const target = await resolveSafePath(root, joinPath(dir.virtual, body.name), {
          follow: false,
        });
        if (target.exists) throw new AppError(ErrorCode.Conflict, "같은 이름이 이미 있습니다");
        await writeFile(target.real, body.content, { flag: "wx" });
        changed([dir.virtual]);
        return c.json({ entry: await buildEntry(root, target.real, target.virtual) });
      },
    )
    .post(
      "/rename",
      validate("json", z.object({ path: pathSchema, name: nameSchema })),
      async (c) => {
        const body = c.req.valid("json");
        const src = await resolveSafePath(root, body.path, { mustExist: true, follow: false });
        if (src.virtual === "/")
          throw new AppError(ErrorCode.BadRequest, "루트 이름은 바꿀 수 없습니다");
        const dest = await resolveSafePath(root, joinPath(parentPath(src.virtual), body.name), {
          follow: false,
        });
        if (dest.exists) {
          // 대소문자만 바꾸는 경우(대소문자 무시 파일 시스템)는 같은 파일이다
          const [a, b] = await Promise.all([lstat(src.real), lstat(dest.real)]);
          if (a.ino !== b.ino || a.dev !== b.dev) {
            throw new AppError(ErrorCode.Conflict, "같은 이름이 이미 있습니다");
          }
        }
        await rename(src.real, dest.real);
        await movedHistory(src.virtual, dest.virtual);
        await ctx.audit({ action: "rename", target: src.virtual, meta: { to: dest.virtual } });
        changed([parentPath(src.virtual)]);
        return c.json({ entry: await buildEntry(root, dest.real, dest.virtual) });
      },
    )

    // ── 복사/이동/삭제 (T2.6, T2.8) ──
    .post(
      "/conflicts",
      validate("json", z.object({ sources: pathsSchema, dest: pathSchema })),
      async (c) => {
        const body = c.req.valid("json");
        const destDir = await resolveDir(body.dest);
        const names: string[] = [];
        for (const s of body.sources) {
          const name = baseName(s);
          if (name !== "" && (await pathExists(path.join(destDir.real, name)))) names.push(name);
        }
        return c.json({ conflicts: names });
      },
    )
    .post(
      "/copy",
      validate(
        "json",
        z.object({
          sources: pathsSchema,
          dest: pathSchema,
          conflict: conflictPolicySchema.default("rename"),
        }),
      ),
      async (c) => {
        const b = c.req.valid("json");
        return c.json({ task: await transfer("copy", b.sources, b.dest, b.conflict) });
      },
    )
    .post(
      "/move",
      validate(
        "json",
        z.object({
          sources: pathsSchema,
          dest: pathSchema,
          conflict: conflictPolicySchema.default("rename"),
        }),
      ),
      async (c) => {
        const b = c.req.valid("json");
        return c.json({ task: await transfer("move", b.sources, b.dest, b.conflict) });
      },
    )
    .post("/delete", validate("json", z.object({ paths: pathsSchema })), async (c) => {
      const { paths } = c.req.valid("json");
      const items: string[] = [];
      for (const p of paths) {
        const r = await resolveSafePath(root, p, { mustExist: true, follow: false });
        if (r.virtual === "/")
          throw new AppError(ErrorCode.BadRequest, "루트는 삭제할 수 없습니다");
        items.push(r.virtual);
      }
      const task = startTask(
        "trash",
        `${items.length === 1 ? baseName(items[0] ?? "") : `${items.length}개 항목`} 휴지통으로`,
        async (h) => {
          h.setTotal(items.length, 0);
          for (const v of items) {
            h.signal.throwIfAborted();
            h.setCurrent(baseName(v));
            await trash.put(v);
            h.touchDir(parentPath(v));
            h.addDone(1);
          }
          await ctx.audit({ action: "trash", meta: { count: items.length } });
        },
      );
      return c.json({ task });
    })

    // ── 휴지통 (T2.7) ──
    .get("/trash", async (c) => c.json({ items: await trash.list() }))
    .post(
      "/trash/restore",
      validate(
        "json",
        z.object({
          ids: z.array(z.uuid()).min(1).max(1000),
          conflict: conflictPolicySchema.default("rename"),
        }),
      ),
      (c) => {
        const b = c.req.valid("json");
        const task = startTask("restore", `${b.ids.length}개 항목 복원`, async (h) => {
          h.setTotal(b.ids.length, 0);
          for (const id of b.ids) {
            h.signal.throwIfAborted();
            const restored = await trash.restore(id, b.conflict);
            if (restored === null) h.skip();
            else h.touchDir(parentPath(restored));
            h.addDone(1);
          }
          await ctx.audit({ action: "trash.restore", meta: { count: b.ids.length } });
        });
        return c.json({ task });
      },
    )
    .post(
      "/trash/delete",
      validate("json", z.object({ ids: z.array(z.uuid()).min(1).max(1000) })),
      (c) => {
        const b = c.req.valid("json");
        const task = startTask("delete", `${b.ids.length}개 항목 영구 삭제`, async (h) => {
          h.setTotal(b.ids.length, 0);
          for (const id of b.ids) {
            h.signal.throwIfAborted();
            await trash.remove(id);
            h.addDone(1);
          }
          await ctx.audit({ action: "trash.delete", meta: { count: b.ids.length } });
        });
        return c.json({ task });
      },
    )
    .post("/trash/empty", (c) => {
      const task = startTask("empty-trash", "휴지통 비우기", async (h) => {
        const n = await trash.empty({ signal: h.signal, onItem: () => h.addDone(1) });
        await ctx.audit({ action: "trash.empty", meta: { count: n } });
      });
      return c.json({ task });
    })

    // ── 압축 (T2.10) ──
    .post(
      "/compress",
      validate(
        "json",
        z.object({
          paths: pathsSchema,
          dest: pathSchema.optional(),
          name: nameSchema.optional(),
          conflict: conflictPolicySchema.default("rename"),
        }),
      ),
      async (c) => {
        const b = c.req.valid("json");
        const items: Array<{ real: string; name: string; virtual: string }> = [];
        for (const p of b.paths) {
          const r = await resolveSafePath(root, p, { mustExist: true });
          if (r.virtual === "/")
            throw new AppError(ErrorCode.BadRequest, "루트는 압축할 수 없습니다");
          items.push({ real: r.real, name: baseName(r.virtual), virtual: r.virtual });
        }
        const destDir = await resolveDir(b.dest ?? parentPath(items[0]?.virtual ?? "/"));
        const zipName =
          b.name ?? (items.length === 1 ? `${items[0]?.name ?? "archive"}.zip` : "압축.zip");
        if (extName(zipName) !== "zip")
          throw new AppError(ErrorCode.ValidationFailed, "이름은 .zip으로 끝나야 합니다");
        const task = startTask("compress", `${zipName} 만들기`, async (h) => {
          h.touchDir(destDir.virtual);
          const m = await measure(
            root,
            items.map((i) => i.real),
            { signal: h.signal },
          );
          h.setTotal(m.files, m.bytes);
          const out = await compressTo(root, items, destDir.virtual, zipName, b.conflict, {
            signal: h.signal,
            onBytes: (n) => h.addDone(1, n),
            onEntry: (n) => h.setCurrent(n),
          });
          if (out === null) h.skip();
        });
        return c.json({ task });
      },
    )
    .post(
      "/extract",
      validate(
        "json",
        z.object({
          path: pathSchema,
          mode: z.enum(["folder", "here"]).default("folder"),
          conflict: conflictPolicySchema.default("rename"),
        }),
      ),
      async (c) => {
        const b = c.req.valid("json");
        const src = await resolveSafePath(root, b.path, { mustExist: true });
        if (extName(src.virtual) !== "zip")
          throw new AppError(ErrorCode.BadRequest, "ZIP 파일만 풀 수 있습니다");
        const parent = parentPath(src.virtual);
        const task = startTask("extract", `${baseName(src.virtual)} 풀기`, async (h) => {
          let destVirtual = parent;
          if (b.mode === "folder") {
            const stem = baseName(src.virtual).replace(/\.zip$/i, "") || "압축 해제";
            const target = await resolveSafePath(root, joinPath(parent, stem), { follow: false });
            const decided = await resolveConflict(target.real, "rename");
            if (decided === null) return;
            await mkdir(decided.dest);
            destVirtual = joinPath(parent, path.basename(decided.dest));
          }
          h.touchDir(parent);
          h.touchDir(destVirtual);
          const result = await extractZip(root, src.real, destVirtual, b.conflict, {
            signal: h.signal,
            onTotal: (n, bytes) => h.setTotal(n, bytes),
            onEntry: (n) => {
              h.setCurrent(n);
              h.addDone(1);
            },
            onBytes: (n) => h.addBytes(n),
            onSkip: () => h.skip(),
          });
          await ctx.audit({ action: "extract", target: src.virtual, meta: result });
        });
        return c.json({ task });
      },
    )

    // ── 작업 (T2.6, T2.23) ──
    .get("/tasks", (c) => c.json({ items: tasks.list() }))
    .post("/tasks/:id/cancel", validate("param", z.object({ id: z.uuid() })), (c) => {
      if (!tasks.cancel(c.req.valid("param").id))
        throw new AppError(ErrorCode.NotFound, "실행 중인 작업이 없습니다");
      return c.json({ ok: true });
    })
    .delete("/tasks", (c) => {
      tasks.clearFinished();
      return c.json({ ok: true });
    })

    // ── 업로드 (T2.4) ──
    .post(
      "/uploads",
      validate(
        "json",
        z.object({
          dir: pathSchema,
          name: nameSchema,
          size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
          conflict: conflictPolicySchema.default("rename"),
          lastModified: z.number().int().positive().optional(),
        }),
      ),
      async (c) => c.json(await svc.uploads.create(c.req.valid("json"))),
    )
    .get("/uploads/:id", validate("param", z.object({ id: z.uuid() })), (c) =>
      c.json(svc.uploads.status(c.req.valid("param").id)),
    )
    .put(
      "/uploads/:id",
      validate("param", z.object({ id: z.uuid() })),
      validate("query", z.object({ offset: z.coerce.number().int().min(0) })),
      async (c) =>
        c.json(
          await svc.uploads.append(
            c.req.valid("param").id,
            c.req.valid("query").offset,
            c.req.raw.body,
          ),
        ),
    )
    .post("/uploads/:id/complete", validate("param", z.object({ id: z.uuid() })), async (c) => {
      const out = await svc.uploads.complete(c.req.valid("param").id, {
        beforeReplace: (v) => version(v, "upload", "before"),
      });
      if (out !== null) {
        await version(out, "upload", "after");
        changed([parentPath(out)]);
      }
      return c.json({ path: out });
    })
    .delete("/uploads/:id", validate("param", z.object({ id: z.uuid() })), async (c) => {
      await svc.uploads.cancel(c.req.valid("param").id);
      return c.json({ ok: true });
    })

    // ── 즐겨찾기 (T2.12) ──
    .get("/favorites", async (c) => {
      const list = (await ctx.kv.get(FAVORITES_KEY, favoritesSchema)) ?? [];
      const items = await Promise.all(
        list.map(async (p) => {
          try {
            const r = await resolveSafePath(root, p, { mustExist: true });
            return { path: r.virtual, name: baseName(r.virtual) || "파일", exists: true };
          } catch {
            return { path: p, name: baseName(p), exists: false };
          }
        }),
      );
      return c.json({ items });
    })
    .put("/favorites", validate("json", z.object({ paths: favoritesSchema })), async (c) => {
      const normalized: string[] = [];
      for (const p of c.req.valid("json").paths) {
        const r = await resolveSafePath(root, p);
        if (!normalized.includes(r.virtual)) normalized.push(r.virtual);
      }
      await ctx.kv.set(FAVORITES_KEY, normalized);
      return c.json({ paths: normalized });
    })

    // ── SMB 자격증명 (T2.35) ──
    .get("/smb", async (c) => {
      const [acct, settings] = await Promise.all([svc.smb.read(), svc.settings()]);
      const body: SmbStatus = {
        configured: acct !== null,
        username: acct?.username ?? null,
        share: "files",
        port: settings.smbPort,
        updatedAt: acct?.updatedAt ?? null,
      };
      return c.json(body);
    })
    .put(
      "/smb",
      validate(
        "json",
        z.object({
          username: z
            .string()
            .regex(SMB_USERNAME_PATTERN, "소문자로 시작하는 영문 소문자/숫자/_/- 1~32자"),
          password: z
            .string()
            .min(SMB_MIN_PASSWORD, `${SMB_MIN_PASSWORD}자 이상이어야 합니다`)
            .max(SMB_MAX_PASSWORD),
        }),
      ),
      async (c) => {
        if (!ctx.isReauthed(c.req.raw)) {
          throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
        }
        const b = c.req.valid("json");
        await svc.smb.write(b.username, b.password);
        await ctx.audit({ action: "smb.credentials.update", target: b.username });
        return c.json({ ok: true });
      },
    )
    .delete("/smb", async (c) => {
      if (!ctx.isReauthed(c.req.raw)) {
        throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
      }
      await svc.smb.clear();
      await ctx.audit({ action: "smb.credentials.clear" });
      return c.json({ ok: true });
    });

  app.onError(onModuleError((err) => ctx.logger.error({ err }, "files request failed")));
  return app;
}

export type FilesApp = ReturnType<typeof createFilesApp>;
