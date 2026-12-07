import { spawn } from "node:child_process";
import { CommandError, run, scrub } from "./run.ts";

// Postgres 덤프/복원 (ADR 054). 접속 정보는 compose가 이 컨테이너에 준 환경변수에서만 온다(gateway가 보내지 않는다).
// 비밀번호는 PGPASSWORD로만 넘긴다 (명령줄 인자에 넣지 않는다) 🔒

export interface PgTarget {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
}

export function parsePgUrl(url: string): PgTarget {
  const u = new URL(url);
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:")
    throw new Error("postgres:// URL이어야 합니다");
  return {
    host: u.hostname,
    port: u.port === "" ? "5432" : u.port,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
}

export function pgEnv(t: PgTarget): Record<string, string> {
  return {
    PGHOST: t.host,
    PGPORT: t.port,
    PGUSER: t.user,
    PGPASSWORD: t.password,
    PGDATABASE: t.database,
    PGCONNECT_TIMEOUT: "10",
    PGAPPNAME: "desk-backup",
  };
}

export async function pgReachable(t: PgTarget): Promise<boolean> {
  try {
    await run("pg_isready", ["-q", "-t", "5"], { env: pgEnv(t) });
    return true;
  } catch {
    return false;
  }
}

/** 사용자 형식(-Fc) 덤프. 소유자/권한은 남기지 않는다(복원 대상 계정이 달라도 되게) */
export async function pgDump(t: PgTarget, file: string): Promise<void> {
  await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`], {
    env: pgEnv(t),
    secrets: [t.password],
  });
}

const SYSTEM_SCHEMA = /^(pg_.*|information_schema)$/;

/** 이름을 큰따옴표 식별자로 */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * 복원 전 SQL: 사용자 스키마를 모두 지우고 public을 다시 만든다. 덤프에 없는 새 테이블(새 버전에서 만든 것)이
 * 남아 다음 마이그레이션이 깨지는 일을 막는다. 같은 트랜잭션 안에서 복원 스크립트가 이어진다.
 */
export function restorePrelude(schemas: readonly string[]): string {
  const drops = schemas
    .filter((s) => !SYSTEM_SCHEMA.test(s))
    .map((s) => `DROP SCHEMA IF EXISTS ${quoteIdent(s)} CASCADE;`);
  return ["SET lock_timeout = '60s';", ...drops, "CREATE SCHEMA IF NOT EXISTS public;", ""].join(
    "\n",
  );
}

async function listSchemas(t: PgTarget): Promise<string[]> {
  const r = await run(
    "psql",
    ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", "SELECT nspname FROM pg_namespace"],
    { env: pgEnv(t), secrets: [t.password] },
  );
  return r.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * 덤프를 한 트랜잭션으로 복원한다: (스키마 삭제 + `pg_restore -f -` 스크립트) | psql --single-transaction.
 * 중간에 실패하면 아무것도 바뀌지 않는다.
 */
export async function pgRestore(t: PgTarget, file: string): Promise<void> {
  const prelude = restorePrelude(await listSchemas(t));
  const env = {
    PATH: process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env["BACKUP_TMP"] ?? "/tmp",
    LANG: "C.UTF-8",
    ...pgEnv(t),
  };
  await new Promise<void>((resolve, reject) => {
    const dump = spawn("pg_restore", ["--no-owner", "--no-privileges", "-f", "-", file], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const psql = spawn(
      "psql",
      ["-X", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", "-"],
      { env, stdio: ["pipe", "ignore", "pipe"] },
    );
    let err = "";
    const collect = (d: Buffer) => {
      if (err.length < 32 * 1024) err += d.toString("utf8");
    };
    dump.stderr.on("data", collect);
    psql.stderr.on("data", collect);
    psql.stdin.write(prelude);
    dump.stdout.pipe(psql.stdin);
    let dumpCode: number | null = null;
    dump.on("close", (c) => {
      dumpCode = c;
    });
    dump.on("error", (e) => reject(new CommandError(`pg_restore 실행 실패: ${e.message}`, null)));
    psql.on("error", (e) => reject(new CommandError(`psql 실행 실패: ${e.message}`, null)));
    psql.on("close", (code) => {
      if (code === 0 && (dumpCode === 0 || dumpCode === null)) resolve();
      else
        reject(
          new CommandError(
            scrub(err.trim().split("\n").slice(-3).join(" / "), [t.password]).slice(0, 600) ||
              `복원 실패 (pg_restore ${dumpCode}, psql ${code})`,
            code,
          ),
        );
    });
  });
}
