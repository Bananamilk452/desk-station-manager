import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ARCHIVE_MANIFEST, ArchiveError, ListingChecker } from "./archive.ts";
import {
  archiveManifestSchema,
  backupManifestSchema,
  SNAPSHOT_HOST,
  SNAPSHOT_MANIFEST,
  SNAPSHOT_SRC_ROOT,
  SNAPSHOT_TAG,
  SNAPSHOT_WORK_DIR,
  type archiveInspectRequest,
  type archiveOpenRequest,
  type BackupEvent,
  type backupRequest,
  type checkRequest,
  type dbRestoreRequest,
  type exportRequest,
  type forgetRequest,
  type keyPasswdRequest,
  type LsEntry,
  type lsRequest,
  type repoRequest,
  type RepoStatus,
  type restoreFullRequest,
  type restoreRequest,
  type SnapshotInfo,
  type SourceId,
} from "./contract.ts";
import { parsePgUrl, pgDump, pgReachable, pgRestore, type PgTarget } from "./pg.ts";
import { buildRepo, escapeGlob, normalizeVolumePath } from "./repo.ts";
import { CommandError, restic, run, type ResticContext } from "./run.ts";

// backup 서비스 작업 (ADR 054). 저장소를 바꾸는 작업은 한 번에 하나만 한다(겹치면 BUSY).

export class OpError extends Error {
  override name = "OpError";
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface OpsConfig {
  restic: ResticContext;
  srcRoot: string;
  stagingRoot: string;
  /** staging 볼륨 안의 덤프 작업 폴더 (스냅샷 경로와 같아야 한다) */
  workDir: string;
  desk: PgTarget | null;
  hindsight: PgTarget | null;
}

type In<T extends z.ZodType> = z.output<T>;

/** CommandError → OpError (restic 종료 코드별) */
export function toOpError(err: unknown): OpError {
  if (err instanceof OpError) return err;
  if (err instanceof ArchiveError) return new OpError("BAD_ARCHIVE", err.message, 400);
  if (err instanceof CommandError) {
    if (err.kind === "missing")
      return new OpError("REPO_MISSING", "저장소가 없습니다 (먼저 초기화하세요)", 404);
    if (err.kind === "wrong_password")
      return new OpError("WRONG_PASSWORD", "백업 암호가 맞지 않습니다", 403);
    if (err.kind === "locked")
      return new OpError("LOCKED", "저장소가 다른 작업에 잠겨 있습니다", 409);
    return new OpError("FAILED", err.message, 502);
  }
  if (err instanceof Error && err.name === "RepoSpecError")
    return new OpError("BAD_REQUEST", err.message, 400);
  return new OpError("FAILED", err instanceof Error ? err.message : "작업 실패", 500);
}

const jobDir = (cfg: OpsConfig, jobId: string) => path.join(cfg.stagingRoot, jobId);

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        files++;
        bytes += (await stat(p)).size;
      }
    }
  };
  if (await exists(dir)) await walk(dir);
  return { files, bytes };
}

const resticSnapshot = z
  .object({
    id: z.string().regex(/^[0-9a-f]{8,64}$/),
    time: z.string(),
    tags: z.array(z.string()).optional(),
    paths: z.array(z.string()).optional(),
    summary: z
      .object({
        total_files_processed: z.number().optional(),
        total_bytes_processed: z.number().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function parseSnapshots(stdout: string): SnapshotInfo[] {
  const json: unknown = JSON.parse(stdout === "" ? "[]" : stdout);
  const list = z.array(z.unknown()).safeParse(json);
  if (!list.success) return [];
  const out: SnapshotInfo[] = [];
  for (const item of list.data) {
    const s = resticSnapshot.safeParse(item);
    if (!s.success) continue;
    out.push({
      id: s.data.id,
      time: s.data.time,
      tags: s.data.tags ?? [],
      paths: s.data.paths ?? [],
      totalBytes: s.data.summary?.total_bytes_processed ?? null,
      totalFiles: s.data.summary?.total_files_processed ?? null,
    });
  }
  return out.toSorted((a, b) => b.time.localeCompare(a.time));
}

export function createOps(cfg: OpsConfig) {
  const r = cfg.restic;
  let busy: string | null = null;

  const exclusive = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    if (busy !== null) throw new OpError("BUSY", `다른 백업 작업이 진행 중입니다 (${busy})`, 409);
    busy = name;
    try {
      return await fn();
    } finally {
      busy = null;
    }
  };

  const snapshotsOf = async (req: In<typeof repoRequest>) => {
    const res = await restic(r, req.repo, req.password, [
      "snapshots",
      "--json",
      "--host",
      SNAPSHOT_HOST,
      "--tag",
      SNAPSHOT_TAG,
    ]);
    return parseSnapshots(res.stdout);
  };

  return {
    busy: () => busy,

    status: async (req: In<typeof repoRequest>): Promise<RepoStatus> => {
      try {
        await restic(r, req.repo, req.password, ["cat", "config"]);
        return { state: "ok", message: "저장소에 연결했습니다" };
      } catch (err) {
        if (err instanceof CommandError) {
          if (err.kind === "missing")
            return { state: "missing", message: "저장소가 아직 없습니다 (초기화하면 만든다)" };
          if (err.kind === "wrong_password")
            return { state: "wrong_password", message: "저장소는 있지만 백업 암호가 다릅니다" };
          if (err.kind === "locked") return { state: "locked", message: "저장소가 잠겨 있습니다" };
          return { state: "error", message: err.message };
        }
        return { state: "error", message: toOpError(err).message };
      }
    },

    init: (req: In<typeof repoRequest>) =>
      exclusive("init", async () => {
        if (req.repo.kind === "local") {
          // 로컬 저장소 폴더의 상위는 미리 만든다 (restic이 마지막 폴더만 만든다)
          const inv = buildRepo(req.repo, r.roots);
          await mkdir(path.dirname(inv.repository), { recursive: true });
        }
        await restic(r, req.repo, req.password, ["init"]);
        return { ok: true as const };
      }),

    backup: (req: In<typeof backupRequest>, emit: (e: BackupEvent) => void) =>
      exclusive("backup", async () => {
        if (cfg.desk === null) throw new OpError("CONFIG", "DATABASE_URL이 없습니다", 500);
        const warnings: string[] = [];
        await rm(cfg.workDir, { recursive: true, force: true });
        await mkdir(path.join(cfg.workDir, "db"), { recursive: true, mode: 0o700 });
        try {
          emit({ type: "phase", phase: "dump", message: "데이터베이스를 덤프하는 중" });
          await pgDump(cfg.desk, path.join(cfg.workDir, "db", "desk.dump"));
          let hindsight = false;
          if (req.hindsight) {
            if (cfg.hindsight !== null && (await pgReachable(cfg.hindsight))) {
              await pgDump(cfg.hindsight, path.join(cfg.workDir, "db", "hindsight.dump"));
              hindsight = true;
            } else {
              warnings.push("에이전트 메모리 DB(hindsight)에 연결할 수 없어 건너뛰었습니다");
            }
          }
          const sources: SourceId[] = [];
          for (const s of req.sources) {
            if (await exists(path.join(cfg.srcRoot, s))) sources.push(s);
            else warnings.push(`볼륨 ${s}가 backup 컨테이너에 없어 건너뛰었습니다`);
          }
          const manifest = backupManifestSchema.parse({
            ...req.manifest,
            sources,
            dbs: { desk: true, hindsight },
          });
          await writeFile(
            path.join(cfg.workDir, path.basename(SNAPSHOT_MANIFEST)),
            `${JSON.stringify(manifest, null, 2)}\n`,
          );

          emit({ type: "phase", phase: "upload", message: "저장소로 올리는 중" });
          let snapshotId: string | null = null;
          let summary = { dataAdded: 0, totalBytes: 0, totalFiles: 0 };
          const args = [
            "backup",
            "--json",
            "--host",
            SNAPSHOT_HOST,
            "--tag",
            [SNAPSHOT_TAG, ...req.tags].join(","),
            "--exclude",
            `${SNAPSHOT_SRC_ROOT}/terminal-home/.cache`,
            "--exclude",
            `${SNAPSHOT_SRC_ROOT}/files/.desk/trash-tmp`,
            ...sources.map((s) => path.posix.join(cfg.srcRoot, s)),
            cfg.workDir,
          ];
          await restic(r, req.repo, req.password, args, {
            okCodes: [3],
            onLine: (line) => {
              let msg: unknown;
              try {
                msg = JSON.parse(line);
              } catch {
                return;
              }
              if (!isRecord(msg)) return;
              const t = msg["message_type"];
              const num = (k: string) => (typeof msg[k] === "number" ? msg[k] : 0);
              if (t === "status") {
                emit({
                  type: "progress",
                  percent: Math.round(num("percent_done") * 1000) / 10,
                  bytesDone: num("bytes_done"),
                  totalBytes: num("total_bytes"),
                  filesDone: num("files_done"),
                  totalFiles: num("total_files"),
                });
              } else if (t === "summary") {
                snapshotId = typeof msg["snapshot_id"] === "string" ? msg["snapshot_id"] : null;
                summary = {
                  dataAdded: num("data_added_packed") || num("data_added"),
                  totalBytes: num("total_bytes_processed"),
                  totalFiles: num("total_files_processed"),
                };
              } else if (t === "error") {
                const e = msg["error"];
                const item = typeof msg["item"] === "string" ? msg["item"] : "";
                const m =
                  isRecord(e) && typeof e["message"] === "string" ? e["message"] : "읽기 오류";
                if (warnings.length < 20)
                  warnings.push(`${item.slice(0, 200)}: ${m.slice(0, 200)}`);
              }
            },
          });
          if (snapshotId === null) throw new OpError("FAILED", "스냅샷 ID를 받지 못했습니다", 502);
          emit({
            type: "done",
            snapshotId,
            ...summary,
            dbs: { desk: true, hindsight },
            warnings,
          });
        } finally {
          await rm(cfg.workDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }),

    snapshots: snapshotsOf,

    ls: async (req: In<typeof lsRequest>): Promise<{ items: LsEntry[]; truncated: boolean }> => {
      const dir = normalizeVolumePath(req.path);
      const root = path.posix.join(SNAPSHOT_SRC_ROOT, req.source);
      const target = dir === "/" ? root : `${root}${dir}`;
      const items: LsEntry[] = [];
      let truncated = false;
      await restic(r, req.repo, req.password, ["ls", "--json", req.snapshot, target], {
        onLine: (line) => {
          let n: unknown;
          try {
            n = JSON.parse(line);
          } catch {
            return;
          }
          if (!isRecord(n) || n["message_type"] !== "node" || typeof n["path"] !== "string") return;
          const p = n["path"];
          if (path.posix.dirname(p) !== target) return;
          if (items.length >= 2000) {
            truncated = true;
            return;
          }
          const type = n["type"];
          items.push({
            name: typeof n["name"] === "string" ? n["name"] : path.posix.basename(p),
            type: type === "file" || type === "dir" || type === "symlink" ? type : "other",
            path: p.slice(root.length) || "/",
            size: typeof n["size"] === "number" ? n["size"] : null,
            mtime: typeof n["mtime"] === "string" ? n["mtime"] : null,
          });
        },
      });
      items.sort((a, b) =>
        a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1,
      );
      return { items, truncated };
    },

    restore: (req: In<typeof restoreRequest>) =>
      exclusive("restore", async () => {
        const out = path.join(jobDir(cfg, req.jobId), "out");
        await rm(jobDir(cfg, req.jobId), { recursive: true, force: true });
        await mkdir(out, { recursive: true });
        const root = path.posix.join(SNAPSHOT_SRC_ROOT, req.source);
        const seen = new Set<string>();
        for (const raw of req.paths) {
          const p = normalizeVolumePath(raw);
          if (seen.has(p)) continue;
          seen.add(p);
          if (p === "/") {
            await restic(r, req.repo, req.password, [
              "restore",
              `${req.snapshot}:${root}`,
              "--target",
              out,
            ]);
            continue;
          }
          const parent = path.posix.dirname(p);
          const base = path.posix.basename(p);
          const target =
            parent === "/" ? out : path.join(out, ...parent.split("/").filter(Boolean));
          await mkdir(target, { recursive: true });
          await restic(r, req.repo, req.password, [
            "restore",
            `${req.snapshot}:${parent === "/" ? root : `${root}${parent}`}`,
            "--include",
            `/${escapeGlob(base)}`,
            "--target",
            target,
          ]);
        }
        const st = await dirStats(out);
        return { dir: `${req.jobId}/out`, ...st };
      }),

    restoreFull: (req: In<typeof restoreFullRequest>) =>
      exclusive("restore-full", async () => {
        const full = path.join(jobDir(cfg, req.jobId), "full");
        await rm(full, { recursive: true, force: true });
        await mkdir(full, { recursive: true });
        await restic(r, req.repo, req.password, ["restore", req.snapshot, "--target", full]);
        const raw = await readFile(path.join(full, SNAPSHOT_MANIFEST), "utf8").catch(() => null);
        if (raw === null)
          throw new OpError("BAD_SNAPSHOT", "Desk 백업 스냅샷이 아닙니다 (매니페스트 없음)", 422);
        const manifest = backupManifestSchema.safeParse(JSON.parse(raw));
        if (!manifest.success)
          throw new OpError("BAD_SNAPSHOT", "백업 매니페스트 형식이 올바르지 않습니다", 422);
        return { dir: `${req.jobId}/full`, manifest: manifest.data };
      }),

    forget: (req: In<typeof forgetRequest>) =>
      exclusive("forget", async () => {
        const res = await restic(r, req.repo, req.password, [
          "forget",
          "--json",
          "--host",
          SNAPSHOT_HOST,
          "--tag",
          SNAPSHOT_TAG,
          "--group-by",
          "host",
          "--keep-daily",
          String(req.keep.daily),
          "--keep-weekly",
          String(req.keep.weekly),
          "--keep-monthly",
          String(req.keep.monthly),
          "--prune",
        ]);
        let removed = 0;
        let kept = 0;
        // --prune가 붙으면 JSON 뒤에 일반 출력이 이어질 수 있다. 첫 줄의 JSON 배열만 읽는다
        const first = res.stdout.split("\n").find((l) => l.trim().startsWith("["));
        if (first !== undefined) {
          const groups: unknown = JSON.parse(first);
          if (Array.isArray(groups))
            for (const g of groups as unknown[]) {
              if (!isRecord(g)) continue;
              if (Array.isArray(g["remove"])) removed += g["remove"].length;
              if (Array.isArray(g["keep"])) kept += g["keep"].length;
            }
        }
        return { removed, kept };
      }),

    check: (req: In<typeof checkRequest>) =>
      exclusive("check", async () => {
        const args = ["check"];
        if (req.readDataPercent > 0) args.push(`--read-data-subset=${req.readDataPercent}%`);
        try {
          await restic(r, req.repo, req.password, args);
          return { ok: true, message: "저장소 검사 통과" };
        } catch (err) {
          const e = toOpError(err);
          if (e.code !== "FAILED") throw e;
          return { ok: false, message: e.message };
        }
      }),

    keyPasswd: (req: In<typeof keyPasswdRequest>) =>
      exclusive("key-passwd", async () => {
        const dir = path.join(r.tmpDir, `k-${Date.now().toString(36)}`);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, "new");
        try {
          await writeFile(file, req.newPassword, { mode: 0o600 });
          await restic(r, req.repo, req.password, ["key", "passwd", "--new-password-file", file], {
            extraSecrets: [req.newPassword],
          });
          return { ok: true as const };
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),

    export: (req: In<typeof exportRequest>) =>
      exclusive("export", async () => {
        const dir = jobDir(cfg, req.jobId);
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true });
        const dest = { kind: "staging" as const, jobId: req.jobId };
        await restic(r, dest, req.password, ["init", "--copy-chunker-params"], {
          fromRepo: req.repo,
        });
        await restic(r, dest, req.password, ["copy", req.snapshot], { fromRepo: req.repo });
        const snaps = await snapshotsOf({ repo: dest, password: req.password });
        const snap = snaps[0];
        if (snap === undefined) throw new OpError("FAILED", "스냅샷을 복사하지 못했습니다", 502);
        const dumped = await restic(r, dest, req.password, ["dump", snap.id, SNAPSHOT_MANIFEST]);
        const inner = backupManifestSchema.safeParse(JSON.parse(dumped.stdout));
        if (!inner.success)
          throw new OpError("BAD_SNAPSHOT", "Desk 백업 스냅샷이 아닙니다 (매니페스트 없음)", 422);
        const outer = archiveManifestSchema.parse({
          ...inner.data,
          archive: { snapshotId: snap.id, snapshotTime: snap.time, exportedAt: req.exportedAt },
        });
        await writeFile(path.join(dir, ARCHIVE_MANIFEST), `${JSON.stringify(outer, null, 2)}\n`);
        const name = `desk-backup-${snap.time.slice(0, 10)}-${snap.id.slice(0, 8)}.tar`;
        await run("tar", ["-cf", name, ARCHIVE_MANIFEST, "repo"], { cwd: dir });
        await rm(path.join(dir, "repo"), { recursive: true, force: true });
        await rm(path.join(dir, ARCHIVE_MANIFEST), { force: true });
        return { file: name, size: (await stat(path.join(dir, name))).size };
      }),

    archiveInspect: async (req: In<typeof archiveInspectRequest>) => {
      const file = path.join(jobDir(cfg, req.jobId), "upload.tar");
      const size = (await stat(file).catch(() => null))?.size;
      if (size === undefined) throw new OpError("NOT_FOUND", "업로드한 아카이브가 없습니다", 404);
      const checker = new ListingChecker();
      let bad: unknown = null;
      await run("tar", ["--list", "--verbose", "--numeric-owner", "-f", file], {
        onLine: (l) => {
          if (bad !== null) return;
          try {
            checker.add(l);
          } catch (err) {
            bad = err;
          }
        },
      }).catch((err: unknown) => {
        throw new ArchiveError(
          err instanceof CommandError ? "tar 아카이브가 아니거나 손상되었습니다" : String(err),
        );
      });
      if (bad !== null) throw toOpError(bad);
      checker.finish();
      const raw = await run("tar", ["-xOf", file, ARCHIVE_MANIFEST]);
      let json: unknown;
      try {
        json = JSON.parse(raw.stdout);
      } catch {
        throw new OpError("BAD_ARCHIVE", "아카이브 매니페스트를 읽을 수 없습니다", 400);
      }
      const manifest = archiveManifestSchema.safeParse(json);
      if (!manifest.success)
        throw new OpError("BAD_ARCHIVE", "아카이브 매니페스트 형식이 올바르지 않습니다", 400);
      return { manifest: manifest.data, size };
    },

    archiveOpen: (req: In<typeof archiveOpenRequest>) =>
      exclusive("archive-open", async () => {
        const dir = jobDir(cfg, req.jobId);
        const file = path.join(dir, "upload.tar");
        if (!(await exists(path.join(dir, "repo", "config")))) {
          // 목록 검사를 다시 한 뒤 저장소만 푼다 (소유자/권한은 따르지 않는다)
          const checker = new ListingChecker();
          await run("tar", ["--list", "--verbose", "--numeric-owner", "-f", file], {
            onLine: (l) => checker.add(l),
          });
          checker.finish();
          await run("tar", ["-xf", file, "--no-same-owner", "--no-same-permissions", "repo"], {
            cwd: dir,
          });
        }
        const items = await snapshotsOf({
          repo: { kind: "staging", jobId: req.jobId },
          password: req.password,
        });
        await rm(file, { force: true });
        return { items };
      }),

    dbRestore: (req: In<typeof dbRestoreRequest>) =>
      exclusive("db-restore", async () => {
        const file = path.join(
          jobDir(cfg, req.jobId),
          "full",
          SNAPSHOT_WORK_DIR,
          "db",
          `${req.db}.dump`,
        );
        if (!(await exists(file)))
          throw new OpError("NOT_FOUND", `백업에 ${req.db} DB 덤프가 없습니다`, 404);
        const target = req.db === "desk" ? cfg.desk : cfg.hindsight;
        if (target === null || !(await pgReachable(target)))
          throw new OpError("UNAVAILABLE", `${req.db} DB에 연결할 수 없습니다`, 503);
        await pgRestore(target, file);
        return { ok: true as const };
      }),

    stagingDelete: async (jobId: string) => {
      await rm(jobDir(cfg, jobId), { recursive: true, force: true });
      return { ok: true as const };
    },
  };
}

export type Ops = ReturnType<typeof createOps>;

export function pgTargetFromEnv(url: string | undefined): PgTarget | null {
  if (url === undefined || url === "") return null;
  return parsePgUrl(url);
}
