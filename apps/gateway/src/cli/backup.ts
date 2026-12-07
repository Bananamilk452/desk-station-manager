import { randomUUID } from "node:crypto";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parsePgUrl, pgRestore } from "@desk/backup/pg";
import { createDb, sql } from "@desk/db";
import { PgBoss } from "pg-boss";
import { MAINTENANCE_FILE } from "../backup/maintenance.ts";
import { BACKUP_REQUEST_JOB } from "../backup/service.ts";
import { UPGRADE_REPORT_FILE, upgradeReportSchema } from "../upgrade/updates.ts";
import { CliError } from "./reset-password.ts";

// 백업/업그레이드 CLI (T14.14, ADR 055). 호스트 업그레이드 스크립트가 부른다.
//   pnpm cli backup [--trigger pre_upgrade|cli] [--timeout <분>]   실행 중인 gateway에 전체 백업을 시키고 끝까지 기다린다
//   pnpm cli upgrade-report --status rolled_back --from 0.14.0 --to 0.15.0 [--message ...]
//   pnpm cli maintenance off    중단된 복원 표시를 지운다 (CLI로 다시 복원한 뒤)

export function parseFlags(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = "true";
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

export async function runBackupAndWait(databaseUrl: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const trigger = flags["trigger"] ?? "cli";
  if (trigger !== "cli" && trigger !== "pre_upgrade" && trigger !== "manual")
    throw new CliError("--trigger는 cli, pre_upgrade, manual 중 하나");
  const timeoutMin = Number(flags["timeout"] ?? "360");
  if (!Number.isFinite(timeoutMin) || timeoutMin <= 0)
    throw new CliError("--timeout은 분 단위 양수");
  const requestId = randomUUID();
  const boss = new PgBoss({
    connectionString: databaseUrl,
    schema: "pgboss",
    supervise: false,
    schedule: false,
  });
  await boss.start();
  try {
    await boss.createQueue(BACKUP_REQUEST_JOB);
    await boss.send(BACKUP_REQUEST_JOB, { requestId, trigger });
  } finally {
    await boss.stop({ graceful: false });
  }
  console.log(`백업을 요청했습니다 (${requestId}). 끝날 때까지 기다립니다…`);
  const handle = createDb(databaseUrl, { max: 1 });
  const started = Date.now();
  const deadline = started + timeoutMin * 60_000;
  try {
    let lastProgress = "";
    for (;;) {
      const r = await handle.db.execute<{
        status: string;
        message: string | null;
        snapshot_id: string | null;
      }>(
        sql`select status, message, snapshot_id from backup_runs where kind = 'backup' and meta->>'requestId' = ${requestId} order by started_at`,
      );
      const rows = r.rows;
      if (rows.length > 0 && rows.every((x) => x.status !== "running")) {
        const failed = rows.filter((x) => x.status === "failed");
        for (const x of rows)
          console.log(
            `- ${x.status}${x.snapshot_id === null ? "" : ` 스냅샷 ${x.snapshot_id.slice(0, 8)}`}${x.message === null ? "" : ` (${x.message})`}`,
          );
        if (failed.length > 0) throw new CliError(`백업 실패: ${failed[0]?.message ?? ""}`);
        console.log("백업을 마쳤습니다");
        return;
      }
      const p = `${rows.length}개 저장소 중 ${rows.filter((x) => x.status !== "running").length}개 완료`;
      if (rows.length > 0 && p !== lastProgress) {
        console.log(p);
        lastProgress = p;
      }
      if (Date.now() > deadline) throw new CliError("백업이 제한 시간 안에 끝나지 않았습니다");
      // 요청을 받을 gateway가 없으면 기록이 생기지 않는다
      if (rows.length === 0 && Date.now() > started + 120_000)
        throw new CliError(
          "gateway가 백업 요청을 받지 않았습니다 (gateway가 실행 중인지 확인하세요)",
        );
      await new Promise((res) => setTimeout(res, 2000));
    }
  } finally {
    await handle.close();
  }
}

export async function writeUpgradeReport(configDir: string, args: string[]): Promise<void> {
  const f = parseFlags(args);
  const parsed = upgradeReportSchema.safeParse({
    status: f["status"],
    from: f["from"],
    to: f["to"],
    message: f["message"] ?? "",
    at: new Date().toISOString(),
  });
  if (!parsed.success)
    throw new CliError(
      "사용법: upgrade-report --status rolled_back|failed|succeeded --from X --to Y [--message ...]",
    );
  await writeFile(path.join(configDir, UPGRADE_REPORT_FILE), JSON.stringify(parsed.data), {
    mode: 0o600,
  });
  console.log("업그레이드 결과를 남겼습니다 (gateway가 다음 기동 때 알림/감사 로그로 옮긴다)");
}

/** `pnpm cli db-dumps`: 마이그레이션 전 덤프 목록 (최신 먼저, 이름만) */
export async function listDumps(dir: string): Promise<string[]> {
  const files = (await readdir(dir).catch(() => [])).filter((f) =>
    /^pre-migrate-[0-9A-Za-z.+_-]+\.dump$/.test(f),
  );
  const withTime = await Promise.all(
    files.map(async (f) => ({ f, t: (await stat(path.join(dir, f))).mtimeMs })),
  );
  return withTime.toSorted((a, b) => b.t - a.t).map((x) => x.f);
}

/**
 * `pnpm cli db-restore <덤프 이름>` (롤백, ADR 055) 🔒: 사용자 스키마를 지우고 덤프를 한 트랜잭션으로 복원한다.
 * gateway가 멈춘 상태에서 `docker compose run --rm --no-deps gateway ...`로 부른다.
 */
export async function restoreDump(
  databaseUrl: string,
  dir: string,
  name: string | undefined,
): Promise<void> {
  if (name === undefined || !/^pre-migrate-[0-9A-Za-z.+_-]+\.dump$/.test(name))
    throw new CliError("사용법: pnpm cli db-restore pre-migrate-<이전>-<다음>.dump");
  const file = path.join(dir, name);
  if ((await stat(file).catch(() => null)) === null) throw new CliError(`덤프가 없습니다: ${name}`);
  console.log(`${name}을(를) 복원합니다…`);
  await pgRestore(parsePgUrl(databaseUrl), file);
  console.log("복원했습니다");
}

export async function maintenanceOff(configDir: string): Promise<void> {
  await rm(path.join(configDir, MAINTENANCE_FILE), { force: true });
  console.log("유지보수 표시를 지웠습니다. gateway를 다시 시작하세요");
}
