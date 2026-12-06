import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { and, desc, eq, inArray, isNotNull, isNull, schema, sql, type Database } from "@desk/db";
import { resolveConflict, walk } from "@desk/module-files/fs-utils";
import { isInsideRoot, resolveSafePath } from "@desk/module-files/safe-path";
import {
  baseName,
  joinPath,
  normalizeVirtualPath,
  parentPath,
  PathError,
  RESERVED_DIR,
} from "@desk/module-files/shared/paths";
import type { ModuleVersions, VersionCaptureResult } from "@desk/module-sdk/server";
import {
  AppError,
  ErrorCode,
  type DeletedVersions,
  type FileVersion,
  type VersionList,
  type VersionSource,
  type VersionUsage,
} from "@desk/shared";
import type { AuditService } from "../core/audit.ts";
import type { Logger } from "../logger.ts";
import { versionsSettingsSchema, type VersionsSettings } from "../modules/core-modules.ts";
import { BLOB_CODEC, BlobStore, hashFile } from "./blob-store.ts";
import { normalizeFolder, trackDecision } from "./policy.ts";
import { planPrune } from "./retention.ts";

// 버전 히스토리 코어 서비스 (SPEC 7.18, T11.2~T11.11, ADR 046, 047).
// 저장소는 versions-data 볼륨(파일 볼륨 밖)이고, 파일 볼륨의 내용은 resolveSafePath로 검증한 경로에서만 읽는다.

export const VERSIONS_MODULE_ID = "versions";
export const VERSIONS_PRUNE_JOB = "versions.prune";
export const VERSIONS_BASELINE_JOB = "versions.baseline";

const GB = 1024 ** 3;
const TEXT_LIMIT = 2 * 1024 * 1024;
const BASELINE_MAX_FILES = 20_000;
const ORPHAN_GRACE_MS = 60 * 60_000;

type Row = typeof schema.fileVersions.$inferSelect;
type Phase = "before" | "after";

export interface VersionService {
  /** 모듈 SDK v8 `ctx.versions` */
  moduleApi: () => ModuleVersions;
  capture: (
    path: string,
    opts: { source: VersionSource; phase: Phase; bundle?: boolean },
  ) => Promise<VersionCaptureResult>;
  moved: (from: string, to: string) => Promise<void>;
  changed: ModuleVersions["changed"];
  /** 지연 중인 외부 변경을 바로 처리한다 (테스트, 종료) */
  flush: () => Promise<void>;
  list: (path: string) => Promise<VersionList>;
  deleted: () => Promise<DeletedVersions>;
  get: (id: string) => Promise<FileVersion>;
  text: (id: string) => Promise<{ id: string; text: string; binary: boolean; truncated: boolean }>;
  open: (id: string) => Promise<{ version: FileVersion; stream: Readable }>;
  restore: (
    id: string,
    opts: { etag: string | null; asCopy: boolean },
  ) => Promise<{ path: string; etag: string; asCopy: boolean }>;
  usage: () => Promise<VersionUsage>;
  prune: () => Promise<{ removed: number; blobs: number }>;
  purge: () => Promise<{ versions: number }>;
  baseline: () => Promise<{ captured: number }>;
  setFolderDisabled: (folder: string, disabled: boolean) => Promise<VersionsSettings>;
  settings: () => Promise<VersionsSettings>;
  stop: () => void;
}

export interface VersionServiceDeps {
  db: Database;
  logger: Logger;
  audit: AuditService;
  filesRoot: string;
  versionsDir: string;
  getSettings: () => Promise<Record<string, unknown>>;
  saveSettings: (values: Record<string, unknown>) => Promise<void>;
  /** 노트 볼트 경로 (notes 모듈 설정). 없으면 null */
  notesVault: () => Promise<string | null>;
  /** 외부 변경 디바운스 (기본 5초) */
  debounceMs?: number;
  now?: () => Date;
}

function toDto(r: Row): FileVersion {
  return {
    id: r.id,
    path: r.path,
    size: r.size,
    mtime: r.mtime?.toISOString() ?? null,
    source: versionSourceOf(r.source),
    phase: r.phase === "before" ? "before" : "after",
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt?.toISOString() ?? null,
  };
}

function versionSourceOf(s: string): VersionSource {
  switch (s) {
    case "web":
    case "upload":
    case "agent":
    case "automation":
    case "external":
    case "restore":
    case "baseline":
      return s;
    default:
      return "external";
  }
}

/** 경로가 이 접두사 자신이거나 그 하위 (SQL) */
const underPath = (p: string) =>
  p === "/"
    ? sql`true`
    : sql`(${schema.fileVersions.path} = ${p} or starts_with(${schema.fileVersions.path}, ${`${p}/`}))`;

export const contentEtag = (hash: string) => hash.slice(0, 20);

/** 지금 파일 내용의 etag (메모 etag와 같은 규칙: SHA-256 앞 20자) */
async function currentEtag(real: string): Promise<string> {
  return contentEtag((await hashFile(real)).hash);
}

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

const pad = (n: number) => String(n).padStart(2, "0");

export function createVersionService(deps: VersionServiceDeps): VersionService {
  const { db, logger, filesRoot } = deps;
  const now = deps.now ?? (() => new Date());
  if (isInsideRoot(path.resolve(filesRoot), path.resolve(deps.versionsDir))) {
    // 🔒 T11.3: 버전 저장소가 파일 볼륨 안에 있으면 경로 검증/SMB/에이전트 도구로 닿는다
    throw new Error("VERSIONS_DIR는 파일 볼륨 밖이어야 합니다");
  }
  const blobs = new BlobStore(deps.versionsDir);
  let ready: Promise<void> | null = null;
  const init = () =>
    (ready ??= blobs.init().catch((err: unknown) => {
      ready = null;
      throw err;
    }));

  // blob 쓰기/참조 수 변경과 GC는 순서대로 (ADR 046)
  let chain: Promise<unknown> = Promise.resolve();
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  const settings = async (): Promise<VersionsSettings> =>
    versionsSettingsSchema.parse(await deps.getSettings().catch(() => ({})));

  const latestOf = async (p: string): Promise<Row | undefined> =>
    (
      await db
        .select()
        .from(schema.fileVersions)
        .where(eq(schema.fileVersions.path, p))
        .orderBy(desc(schema.fileVersions.createdAt))
        .limit(1)
    )[0];

  const undelete = (p: string) =>
    db
      .update(schema.fileVersions)
      .set({ deletedAt: null })
      .where(and(eq(schema.fileVersions.path, p), isNotNull(schema.fileVersions.deletedAt)));

  const capture = async (
    input: string,
    opts: { source: VersionSource; phase: Phase; bundle?: boolean },
  ): Promise<VersionCaptureResult> => {
    const s = await settings();
    if (!s.enabled) return { captured: false, reason: "버전 기록이 꺼져 있습니다" };
    const r = await resolveSafePath(filesRoot, input);
    if (!r.exists) return { captured: false, reason: "파일이 없습니다" };
    const st = await stat(r.real);
    if (!st.isFile()) return { captured: false, reason: "파일이 아닙니다" };
    const decision = trackDecision(r.virtual, st.size, s);
    if (!decision.ok) return { captured: false, reason: decision.reason };
    await init();
    return withLock(async () => {
      const latest = await latestOf(r.virtual);
      const quick = await hashFile(r.real);
      if (latest !== undefined && latest.blobHash === quick.hash) {
        if (latest.deletedAt !== null) await undelete(r.virtual);
        return { captured: false, versionId: latest.id, reason: "마지막 버전과 같습니다" };
      }
      let hash = quick.hash;
      let size = quick.size;
      let storedSize = await blobs.storedSize(hash);
      if (storedSize === null) {
        // 읽는 사이 바뀌었으면 실제로 저장한 내용의 해시를 쓴다
        const put = await blobs.putFile(r.real);
        hash = put.hash;
        size = put.size;
        storedSize = put.storedSize;
        if (latest !== undefined && latest.blobHash === hash) {
          if (latest.deletedAt !== null) await undelete(r.virtual);
          return { captured: false, versionId: latest.id, reason: "마지막 버전과 같습니다" };
        }
      }
      const at = now();
      const mtime = st.mtime;
      const s2 = await settings();
      const bundleMs = s2.noteBundleMinutes * 60_000;
      const versionId = await db.transaction(async (tx) => {
        await tx
          .insert(schema.versionBlobs)
          .values({ hash, size, storedSize: storedSize ?? 0, codec: BLOB_CODEC, refCount: 1 })
          .onConflictDoUpdate({
            target: schema.versionBlobs.hash,
            set: { refCount: sql`${schema.versionBlobs.refCount} + 1` },
          });
        if (
          opts.bundle === true &&
          bundleMs > 0 &&
          latest !== undefined &&
          latest.deletedAt === null &&
          opts.phase === "after" &&
          latest.phase === "after" &&
          latest.source === opts.source &&
          at.getTime() - latest.createdAt.getTime() < bundleMs
        ) {
          await tx
            .update(schema.fileVersions)
            .set({ blobHash: hash, size, mtime, updatedAt: at })
            .where(eq(schema.fileVersions.id, latest.id));
          await tx
            .update(schema.versionBlobs)
            .set({ refCount: sql`${schema.versionBlobs.refCount} - 1` })
            .where(eq(schema.versionBlobs.hash, latest.blobHash));
          return latest.id;
        }
        const [row] = await tx
          .insert(schema.fileVersions)
          .values({
            path: r.virtual,
            blobHash: hash,
            size,
            mtime,
            source: opts.source,
            phase: opts.phase,
            createdAt: at,
            updatedAt: at,
          })
          .returning({ id: schema.fileVersions.id });
        await tx
          .update(schema.fileVersions)
          .set({ deletedAt: null })
          .where(
            and(eq(schema.fileVersions.path, r.virtual), isNotNull(schema.fileVersions.deletedAt)),
          );
        return row?.id ?? "";
      });
      return { captured: true, versionId };
    });
  };

  const moved = async (from: string, to: string) => {
    const f = normalizeVirtualPath(from);
    const t = normalizeVirtualPath(to);
    if (f === t || f === "/") return;
    await db
      .update(schema.fileVersions)
      .set({
        path: sql`${t} || substr(${schema.fileVersions.path}, char_length(${f}) + 1)`,
      })
      .where(underPath(f));
  };

  const markDeleted = async (p: string) => {
    await db
      .update(schema.fileVersions)
      .set({ deletedAt: now() })
      .where(and(underPath(p), isNull(schema.fileVersions.deletedAt)));
  };

  // ── 외부 변경 (T11.6): 경로별 디바운스 ──
  const debounceMs = deps.debounceMs ?? 5000;
  const pending = new Map<string, { event: string; timer: NodeJS.Timeout }>();
  const processEvent = async (p: string, event: string) => {
    try {
      if (event === "add" || event === "change") {
        await capture(p, { source: "external", phase: "after" });
      } else if (event === "unlink" || event === "unlinkDir") {
        const r = await resolveSafePath(filesRoot, p).catch(() => null);
        if (r === null || !r.exists) await markDeleted(normalizeVirtualPath(p));
      }
    } catch (err) {
      if (!(err instanceof PathError))
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "version capture failed",
        );
    }
  };
  const changed: ModuleVersions["changed"] = (events) => {
    for (const e of events) {
      if (e.event === "addDir") continue;
      const prev = pending.get(e.path);
      if (prev !== undefined) clearTimeout(prev.timer);
      const timer = setTimeout(() => {
        pending.delete(e.path);
        void processEvent(e.path, e.event);
      }, debounceMs);
      timer.unref();
      pending.set(e.path, { event: e.event, timer });
    }
  };
  const flush = async () => {
    const items = [...pending.entries()];
    pending.clear();
    for (const [p, v] of items) {
      clearTimeout(v.timer);
      await processEvent(p, v.event);
    }
    await chain;
  };

  const getRow = async (id: string): Promise<Row> => {
    const [row] = await db
      .select()
      .from(schema.fileVersions)
      .where(eq(schema.fileVersions.id, id))
      .limit(1);
    if (row === undefined) throw new AppError(ErrorCode.NotFound, "버전을 찾을 수 없습니다");
    return row;
  };

  const recordKv = async (key: string, value: unknown) => {
    await db
      .insert(schema.moduleKv)
      .values({ moduleId: VERSIONS_MODULE_ID, key, value })
      .onConflictDoUpdate({
        target: [schema.moduleKv.moduleId, schema.moduleKv.key],
        set: { value, updatedAt: sql`now()` },
      });
  };

  const gcUnlocked = async (): Promise<number> => {
    const gone = await db
      .delete(schema.versionBlobs)
      .where(
        and(
          sql`${schema.versionBlobs.refCount} <= 0`,
          sql`not exists (select 1 from ${schema.fileVersions} where ${schema.fileVersions.blobHash} = ${schema.versionBlobs.hash})`,
        ),
      )
      .returning({ hash: schema.versionBlobs.hash });
    for (const g of gone) await blobs.remove(g.hash);
    // 디스크에만 있는 blob (DB 기록 전에 멈춘 경우). 방금 쓰는 중일 수 있어 1시간 지난 것만
    const cutoff = now().getTime() - ORPHAN_GRACE_MS;
    let batch: string[] = [];
    let orphans = 0;
    const sweep = async () => {
      if (batch.length === 0) return;
      const known = new Set(
        (
          await db
            .select({ hash: schema.versionBlobs.hash })
            .from(schema.versionBlobs)
            .where(inArray(schema.versionBlobs.hash, batch))
        ).map((x) => x.hash),
      );
      for (const h of batch)
        if (!known.has(h)) {
          await blobs.remove(h);
          orphans++;
        }
      batch = [];
    };
    for await (const b of blobs.list()) {
      if (b.mtimeMs > cutoff) continue;
      batch.push(b.hash);
      if (batch.length >= 500) await sweep();
    }
    await sweep();
    return gone.length + orphans;
  };

  const stopTimers = () => {
    for (const v of pending.values()) clearTimeout(v.timer);
    pending.clear();
  };

  const service: VersionService = {
    moduleApi: () => ({
      capture: (p, o) =>
        capture(p, {
          source: o.source,
          phase: o.phase,
          ...(o.bundle === true ? { bundle: true } : {}),
        }),
      moved,
      changed,
    }),
    capture,
    moved,
    changed,
    flush,
    settings,

    list: async (input) => {
      const p = normalizeVirtualPath(input);
      const rows = await db
        .select()
        .from(schema.fileVersions)
        .where(eq(schema.fileVersions.path, p))
        .orderBy(desc(schema.fileVersions.createdAt))
        .limit(1000);
      const s = await settings();
      let current: VersionList["current"] = { exists: false, etag: null, size: null };
      let tracked = trackDecision(p, null, s);
      const r = await resolveSafePath(filesRoot, p).catch(() => null);
      if (r !== null && r.exists) {
        const st = await stat(r.real);
        if (st.isFile()) {
          tracked = trackDecision(p, st.size, s);
          current = {
            exists: true,
            size: st.size,
            etag: st.size <= GB ? await currentEtag(r.real) : null,
          };
        }
      }
      return {
        path: p,
        items: rows.map(toDto),
        current,
        tracked: tracked.ok ? { ok: true, reason: null } : { ok: false, reason: tracked.reason },
      };
    },

    deleted: async () => {
      const res = await db.execute<{
        path: string;
        count: string;
        last_at: Date | string;
        deleted_at: Date | string;
        size: string;
        latest_id: string;
      }>(sql`
        select path, count(*) as count, max(created_at) as last_at, max(deleted_at) as deleted_at,
          (array_agg(size order by created_at desc))[1] as size,
          (array_agg(id order by created_at desc))[1] as latest_id
        from ${schema.fileVersions}
        group by path
        having bool_and(deleted_at is not null)
        order by max(deleted_at) desc
        limit 500`);
      return {
        items: res.rows.map((x) => ({
          path: x.path,
          count: Number(x.count),
          lastAt: iso(x.last_at),
          deletedAt: iso(x.deleted_at),
          size: Number(x.size),
          latestId: x.latest_id,
        })),
      };
    },

    get: async (id) => toDto(await getRow(id)),

    text: async (id) => {
      const row = await getRow(id);
      const { data, truncated } = await blobs.read(row.blobHash, TEXT_LIMIT);
      const binary = data.subarray(0, 8192).includes(0);
      return { id, text: binary ? "" : data.toString("utf8"), binary, truncated };
    },

    open: async (id) => {
      const row = await getRow(id);
      return { version: toDto(row), stream: await blobs.open(row.blobHash) };
    },

    restore: async (id, opts) => {
      const row = await getRow(id);
      const tmpDir = path.join(filesRoot, RESERVED_DIR, "tmp");
      if (!opts.asCopy) {
        const r = await resolveSafePath(filesRoot, row.path, { follow: true });
        if (r.exists) {
          if (!(await stat(r.real)).isFile())
            throw new AppError(ErrorCode.Conflict, "같은 자리에 폴더가 있습니다");
          if (opts.etag === null || (await currentEtag(r.real)) !== opts.etag)
            throw new AppError(
              ErrorCode.Conflict,
              "그사이 파일이 바뀌었습니다. 다시 열어 최신 상태에서 복원하세요",
            );
          await capture(row.path, { source: "restore", phase: "before" });
        } else if (opts.etag !== null) {
          throw new AppError(ErrorCode.Conflict, "파일이 지워졌습니다. 다시 열어 확인하세요");
        }
        await mkdir(path.dirname(r.real), { recursive: true });
        await init();
        await blobs.restoreTo(row.blobHash, r.real, tmpDir);
        await capture(row.path, { source: "restore", phase: "after" });
        await deps.audit.record({
          action: "versions.restore",
          target: row.path,
          meta: { versionId: id },
        });
        return { path: r.virtual, etag: contentEtag(row.blobHash), asCopy: false };
      }
      // 사본으로 복원: 같은 폴더에 "이름 (복원 YYYY-MM-DD HHmm).확장자"
      const dirV = parentPath(row.path);
      const dir = await resolveSafePath(filesRoot, dirV);
      await mkdir(dir.real, { recursive: true });
      const name = baseName(row.path);
      const dot = name.lastIndexOf(".");
      const d = row.createdAt;
      const tag = `복원 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`;
      const copyName =
        dot > 0 ? `${name.slice(0, dot)} (${tag})${name.slice(dot)}` : `${name} (${tag})`;
      const target = await resolveSafePath(filesRoot, joinPath(dir.virtual, copyName), {
        follow: false,
      });
      const decided = await resolveConflict(target.real, "rename");
      if (decided === null)
        throw new AppError(ErrorCode.Conflict, "복원할 이름을 정하지 못했습니다");
      await init();
      await blobs.restoreTo(row.blobHash, decided.dest, tmpDir);
      const virtual = joinPath(dir.virtual, path.basename(decided.dest).normalize("NFC"));
      await capture(virtual, { source: "restore", phase: "after" });
      await deps.audit.record({
        action: "versions.restore_copy",
        target: virtual,
        meta: { versionId: id, from: row.path },
      });
      return { path: virtual, etag: contentEtag(row.blobHash), asCopy: true };
    },

    usage: async () => {
      const s = await settings();
      const [v] = await db
        .select({
          versions: sql<string>`count(*)`,
          paths: sql<string>`count(distinct ${schema.fileVersions.path})`,
          logical: sql<string>`coalesce(sum(${schema.fileVersions.size}), 0)`,
        })
        .from(schema.fileVersions);
      const [b] = await db
        .select({
          blobs: sql<string>`count(*)`,
          stored: sql<string>`coalesce(sum(${schema.versionBlobs.storedSize}), 0)`,
        })
        .from(schema.versionBlobs);
      const del = await db.execute<{ n: string }>(sql`
        select count(*) as n from (
          select path from ${schema.fileVersions} group by path having bool_and(deleted_at is not null)
        ) d`);
      const kv = await db
        .select({ value: schema.moduleKv.value })
        .from(schema.moduleKv)
        .where(
          and(
            eq(schema.moduleKv.moduleId, VERSIONS_MODULE_ID),
            eq(schema.moduleKv.key, "lastPrunedAt"),
          ),
        )
        .limit(1);
      const last = kv[0]?.value;
      return {
        enabled: s.enabled,
        versions: Number(v?.versions ?? 0),
        paths: Number(v?.paths ?? 0),
        deletedPaths: Number(del.rows[0]?.n ?? 0),
        logicalBytes: Number(v?.logical ?? 0),
        storedBytes: Number(b?.stored ?? 0),
        blobs: Number(b?.blobs ?? 0),
        maxBytes: Math.round(s.maxTotalGb * GB),
        lastPrunedAt: typeof last === "string" ? last : null,
      };
    },

    prune: async () => {
      const s = await settings();
      await init();
      return withLock(async () => {
        const rows = await db
          .select({
            id: schema.fileVersions.id,
            path: schema.fileVersions.path,
            createdAt: schema.fileVersions.createdAt,
            deletedAt: schema.fileVersions.deletedAt,
            blobHash: schema.fileVersions.blobHash,
            storedSize: schema.versionBlobs.storedSize,
          })
          .from(schema.fileVersions)
          .innerJoin(
            schema.versionBlobs,
            eq(schema.versionBlobs.hash, schema.fileVersions.blobHash),
          );
        const remove = [
          ...planPrune(rows, now(), {
            keepAllHours: s.keepAllHours,
            hourlyDays: s.hourlyDays,
            dailyDays: s.dailyDays,
            weeklyDays: s.weeklyDays,
            maxBytes: Math.round(s.maxTotalGb * GB),
          }),
        ];
        for (let i = 0; i < remove.length; i += 500) {
          const ids = remove.slice(i, i + 500);
          await db.transaction(async (tx) => {
            const gone = await tx
              .delete(schema.fileVersions)
              .where(inArray(schema.fileVersions.id, ids))
              .returning({ hash: schema.fileVersions.blobHash });
            const counts = new Map<string, number>();
            for (const g of gone) counts.set(g.hash, (counts.get(g.hash) ?? 0) + 1);
            for (const [hash, n] of counts)
              await tx
                .update(schema.versionBlobs)
                .set({ refCount: sql`${schema.versionBlobs.refCount} - ${n}` })
                .where(eq(schema.versionBlobs.hash, hash));
          });
        }
        const freed = await gcUnlocked();
        await recordKv("lastPrunedAt", now().toISOString());
        if (remove.length > 0 || freed > 0)
          logger.info({ removed: remove.length, blobs: freed }, "versions pruned");
        return { removed: remove.length, blobs: freed };
      });
    },

    purge: async () => {
      await init();
      return withLock(async () => {
        const gone = await db.delete(schema.fileVersions).returning({ id: schema.fileVersions.id });
        await db.delete(schema.versionBlobs);
        await blobs.purge();
        return { versions: gone.length };
      });
    },

    baseline: async () => {
      const s = await settings();
      if (!s.enabled) return { captured: 0 };
      const vault = await deps.notesVault().catch(() => null);
      const folders = [
        ...new Set([...(vault === null ? [] : [vault]), ...s.baselineFolders].map(normalizeFolder)),
      ];
      let captured = 0;
      let seen = 0;
      for (const folder of folders) {
        const base = await resolveSafePath(filesRoot, folder).catch(() => null);
        if (base === null || !base.exists) continue;
        for await (const w of walk(filesRoot, base.real, { skipNames: new Set([RESERVED_DIR]) })) {
          if (!w.stats.isFile()) continue;
          if (++seen > BASELINE_MAX_FILES) break;
          const virtual =
            w.rel === "" ? base.virtual : joinPath(base.virtual, w.rel.normalize("NFC"));
          if (!trackDecision(virtual, w.stats.size, s).ok) continue;
          const has = await db
            .select({ id: schema.fileVersions.id })
            .from(schema.fileVersions)
            .where(eq(schema.fileVersions.path, virtual))
            .limit(1);
          if (has.length > 0) continue;
          const res = await capture(virtual, { source: "baseline", phase: "after" }).catch(
            (err: unknown) => {
              logger.warn(
                { err: err instanceof Error ? err.message : String(err) },
                "baseline failed",
              );
              return { captured: false };
            },
          );
          if (res.captured) captured++;
        }
      }
      if (captured > 0) logger.info({ captured }, "versions baseline created");
      return { captured };
    },

    setFolderDisabled: async (folder, disabled) => {
      const p = normalizeFolder(normalizeVirtualPath(folder));
      const s = await settings();
      const list = s.disabledFolders.map(normalizeFolder).filter((x) => x !== p);
      if (disabled) list.push(p);
      const next = { ...s, disabledFolders: list };
      await deps.saveSettings(next);
      return next;
    },

    stop: stopTimers,
  };
  return service;
}
