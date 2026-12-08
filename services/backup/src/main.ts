import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { createOps, pgTargetFromEnv } from "./ops.ts";
import { SNAPSHOT_WORK_DIR } from "./contract.ts";
import { run } from "./run.ts";
import { createBackupServer } from "./server.ts";

// backup 서비스 진입점 (T14.2, ADR 054). gateway가 내부 토큰 파일을 쓸 때까지 기다렸다가 시작한다.
// 대상 볼륨은 `/backup-src/<id>`에 읽기 전용, staging(복원/내보내기 결과)과 restic 캐시만 쓸 수 있다.

const envSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  BACKUP_TOKEN_FILE: z.string().min(1),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//),
  HINDSIGHT_DATABASE_URL: z.string().optional(),
  BACKUP_SRC_ROOT: z.string().default("/backup-src"),
  BACKUP_STAGING: z.string().default("/staging"),
  BACKUP_LOCAL_ROOT: z.string().default("/backup-local"),
  BACKUP_CACHE: z.string().default("/cache"),
  BACKUP_TMP: z.string().default("/tmp"),
});

function log(obj: Record<string, unknown>, msg: string) {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), msg, ...obj })}\n`);
}

async function waitToken(file: string): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      const t = (await readFile(file, "utf8")).trim();
      if (t.length >= 32) return t;
    } catch {
      // 아직 없다
    }
    if (i % 30 === 0) log({ file }, "waiting for gateway token");
    await sleep(1000);
  }
}

async function version(cmd: string, args: string[]): Promise<string | null> {
  try {
    const r = await run(cmd, args);
    return r.stdout.trim().split("\n")[0]?.slice(0, 120) ?? null;
  } catch {
    return null;
  }
}

async function main() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // 값은 쓰지 않고 키 이름만 쓴다
    console.error(`환경변수 오류: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
    process.exit(1);
  }
  const env = parsed.data;
  const cacheDir = path.join(env.BACKUP_CACHE, "restic");
  await mkdir(cacheDir, { recursive: true });
  const token = await waitToken(env.BACKUP_TOKEN_FILE);
  const resticVersion = await version("restic", ["version"]);
  const pgDumpVersion = await version("pg_dump", ["--version"]);

  const ops = createOps({
    restic: {
      roots: {
        localRoot: env.BACKUP_LOCAL_ROOT,
        stagingRoot: env.BACKUP_STAGING,
        knownHostsFile: path.join(env.BACKUP_CACHE, "known_hosts"),
      },
      cacheDir,
      tmpDir: env.BACKUP_TMP,
    },
    srcRoot: env.BACKUP_SRC_ROOT,
    stagingRoot: env.BACKUP_STAGING,
    workDir: SNAPSHOT_WORK_DIR,
    desk: pgTargetFromEnv(env.DATABASE_URL),
    hindsight: pgTargetFromEnv(env.HINDSIGHT_DATABASE_URL),
  });
  const server = createBackupServer({
    token,
    ops,
    log,
    health: () =>
      Promise.resolve({
        ok: resticVersion !== null && pgDumpVersion !== null,
        restic: resticVersion,
        pgDump: pgDumpVersion,
      }),
  });
  // 백업/복원은 오래 걸린다: 요청 시간 제한을 끈다
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.listen(env.PORT, env.HOST, () =>
    log({ port: env.PORT, restic: resticVersion, pgDump: pgDumpVersion }, "backup listening"),
  );
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main().catch((err: unknown) => {
  console.error("backup failed to start", err instanceof Error ? err.message : err);
  process.exit(1);
});
