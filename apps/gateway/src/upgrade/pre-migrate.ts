import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DbHandle } from "@desk/db";
import type { Journal } from "../backup/manifest.ts";

// 마이그레이션 전 DB 덤프 (T14.12, ADR 055) 🔒
// gateway는 기동 때 적용할 마이그레이션이 있으면 먼저 `pg_dump -Fc`로 덤프를 만든다. 덤프가 실패하면 마이그레이션을
// 하지 않고 기동을 멈춘다(롤백할 수단 없이 스키마를 바꾸지 않는다). 업그레이드 방법과 상관없이 항상 동작한다.

export const APP_VERSION_FILE = "app-version";
export const DUMP_PREFIX = "pre-migrate-";

export interface PendingMigrations {
  /** DB에 적용된 마이그레이션이 하나도 없다 (새 설치) */
  fresh: boolean;
  applied: number;
  pending: string[];
}

/**
 * drizzle 마이그레이터와 같은 규칙: 마지막으로 적용된 항목의 created_at(저널 `when`)보다 나중 항목이 대기 중이다.
 * `drizzle.__drizzle_migrations`가 없으면 새 설치다.
 */
export async function pendingMigrations(
  pool: Pick<DbHandle["pool"], "query">,
  journal: Journal,
): Promise<PendingMigrations> {
  const exists = await pool.query<{ ok: boolean }>(
    "select to_regclass('drizzle.__drizzle_migrations') is not null as ok",
  );
  if (exists.rows[0]?.ok !== true)
    return { fresh: true, applied: 0, pending: journal.entries.map((e) => e.tag) };
  const rows = await pool.query<{ created_at: string | number; n: string | number }>(
    "select max(created_at) as created_at, count(*) as n from drizzle.__drizzle_migrations",
  );
  const last = Number(rows.rows[0]?.created_at ?? 0);
  const applied = Number(rows.rows[0]?.n ?? 0);
  if (applied === 0) return { fresh: true, applied: 0, pending: journal.entries.map((e) => e.tag) };
  return {
    fresh: false,
    applied,
    pending: journal.entries.filter((e) => e.when > last).map((e) => e.tag),
  };
}

const SAFE = /[^0-9A-Za-z.+_-]/g;

export function dumpName(prev: string, next: string): string {
  const p = prev.replace(SAFE, "_").slice(0, 40) || "unknown";
  const n = next.replace(SAFE, "_").slice(0, 40) || "unknown";
  return `${DUMP_PREFIX}${p}-${n}.dump`;
}

export async function readAppVersion(configDir: string): Promise<string | null> {
  const v = await readFile(path.join(configDir, APP_VERSION_FILE), "utf8").catch(() => null);
  const t = v?.trim() ?? "";
  return t === "" ? null : t.slice(0, 64);
}

export async function writeAppVersion(configDir: string, version: string): Promise<void> {
  await writeFile(path.join(configDir, APP_VERSION_FILE), `${version}\n`, { mode: 0o644 });
}

export type DumpRunner = (file: string, databaseUrl: string) => Promise<void>;

/** `pg_dump -Fc`. 비밀번호는 PGPASSWORD로만 넘긴다 (명령줄/로그에 넣지 않는다) */
export const pgDumpRunner: DumpRunner = (file, databaseUrl) =>
  new Promise((resolve, reject) => {
    const u = new URL(databaseUrl);
    const child = spawn(
      "pg_dump",
      ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`],
      {
        env: {
          PATH: process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin",
          PGHOST: u.hostname,
          PGPORT: u.port === "" ? "5432" : u.port,
          PGUSER: decodeURIComponent(u.username),
          PGPASSWORD: decodeURIComponent(u.password),
          PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
          PGCONNECT_TIMEOUT: "15",
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let err = "";
    child.stderr.on("data", (d: Buffer) => {
      if (err.length < 8192) err += d.toString("utf8");
    });
    child.on("error", (e) => reject(new Error(`pg_dump를 실행할 수 없습니다: ${e.message}`)));
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              `pg_dump 실패 (${code}): ${err.trim().split("\n").slice(-2).join(" / ").slice(0, 300)}`,
            ),
          ),
    );
  });

/** 오래된 덤프 정리: 최근 `keep`개만 남긴다 */
export async function pruneDumps(dir: string, keep: number): Promise<string[]> {
  const files = (await readdir(dir).catch(() => [])).filter(
    (f) => f.startsWith(DUMP_PREFIX) && f.endsWith(".dump"),
  );
  const withTime = await Promise.all(
    files.map(async (f) => ({ f, t: (await stat(path.join(dir, f))).mtimeMs })),
  );
  withTime.sort((a, b) => b.t - a.t);
  const removed = withTime.slice(Math.max(keep, 0)).map((x) => x.f);
  for (const f of removed) await rm(path.join(dir, f), { force: true });
  return removed;
}

export interface PreMigrateResult {
  dumped: string | null;
  pending: string[];
  removed: string[];
}

/**
 * 대기 중인 마이그레이션이 있고 새 설치가 아니면 덤프를 만든다. 실패하면 예외를 던진다(호출자는 기동을 멈춘다).
 */
export async function preMigrateDump(o: {
  pool: Pick<DbHandle["pool"], "query">;
  journal: Journal;
  databaseUrl: string;
  dumpsDir: string;
  configDir: string;
  nextVersion: string;
  keep: number;
  runner?: DumpRunner;
}): Promise<PreMigrateResult> {
  const p = await pendingMigrations(o.pool, o.journal);
  if (p.fresh || p.pending.length === 0) return { dumped: null, pending: p.pending, removed: [] };
  const prev = (await readAppVersion(o.configDir)) ?? `m${String(p.applied).padStart(4, "0")}`;
  await mkdir(o.dumpsDir, { recursive: true });
  let name = dumpName(prev, o.nextVersion);
  // 같은 이름이 있으면(같은 업그레이드를 다시 시도) 덮어쓰지 않고 시각을 붙인다
  if (await stat(path.join(o.dumpsDir, name)).catch(() => null))
    name = name.replace(/\.dump$/, `-${new Date().toISOString().replace(/[:.]/g, "")}.dump`);
  const file = path.join(o.dumpsDir, name);
  const partial = `${file}.partial`;
  try {
    await (o.runner ?? pgDumpRunner)(partial, o.databaseUrl);
    await rename(partial, file);
  } catch (err) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw err;
  }
  const removed = await pruneDumps(o.dumpsDir, o.keep);
  return { dumped: name, pending: p.pending, removed };
}
