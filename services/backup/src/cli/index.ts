import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ListingChecker } from "../archive.ts";
import { checkCompat } from "../compat.ts";
import {
  backupManifestSchema,
  SNAPSHOT_HOST,
  SNAPSHOT_MANIFEST,
  SNAPSHOT_SRC_ROOT,
  SNAPSHOT_TAG,
  SNAPSHOT_WORK_DIR,
  type BackupManifest,
} from "../contract.ts";
import { pgReachable, pgRestore, parsePgUrl } from "../pg.ts";
import { parseSnapshots } from "../ops.ts";
import { run } from "../run.ts";
import { z } from "zod";

// 오프라인 전체 복원 CLI (T14.8, ADR 054). 서비스를 멈춘 뒤 쓰기 가능 마운트로 띄운 backup-restore 서비스에서 실행한다:
//   docker compose stop
//   docker compose up -d postgres
//   docker compose --profile restore run --rm backup-restore restore --archive /restore-in/desk-backup.tar --password-file /restore-in/password
//   docker compose up -d
// 저장소에서 바로: RESTIC_REPOSITORY(+자격증명 환경변수)를 주고 `restore --repository [--snapshot <id>|latest]`.

class CliError extends Error {
  override name = "CliError";
}

function flags(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (!a.startsWith("--")) continue;
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = "true";
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

const SRC_ROOT = process.env["BACKUP_SRC_ROOT"] ?? "/backup-src";
const STAGING = process.env["BACKUP_STAGING"] ?? "/staging";
const CACHE = process.env["BACKUP_CACHE"] ?? "/cache";
const TOKENS_ROOT = process.env["RESTORE_TOKENS_ROOT"] ?? "/restore-tokens";

async function readPassword(f: Record<string, string>): Promise<string> {
  if (f["password-file"] !== undefined) return (await readFile(f["password-file"], "utf8")).trim();
  if (process.env["RESTIC_PASSWORD"] !== undefined) return process.env["RESTIC_PASSWORD"];
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin)
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
    return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
  }
  throw new CliError("--password-file 또는 RESTIC_PASSWORD로 백업 암호를 주세요");
}

/** 이 이미지가 아는 버전/마이그레이션 (gateway와 같은 릴리스) */
async function currentLevel(): Promise<{ appVersion: string; tags: string[] }> {
  const base = "/opt/desk-backup";
  const journal = z
    .object({ entries: z.array(z.object({ tag: z.string() }).loose()) })
    .loose()
    .parse(JSON.parse(await readFile(path.join(base, "migrations.json"), "utf8")));
  const pkg = z
    .object({ version: z.string() })
    .loose()
    .parse(JSON.parse(await readFile(path.join(base, "gateway-package.json"), "utf8")));
  return { appVersion: pkg.version, tags: journal.entries.map((e) => e.tag) };
}

async function resticJson(args: string[], env: Record<string, string>): Promise<string> {
  const r = await run("restic", args, {
    env: { RESTIC_CACHE_DIR: path.join(CACHE, "restic"), ...env },
  });
  return r.stdout;
}

async function replaceContents(dest: string, src: string): Promise<void> {
  for (const name of await readdir(dest))
    await rm(path.join(dest, name), { recursive: true, force: true });
  await run("cp", [
    "-R",
    "--no-dereference",
    "--preserve=mode,timestamps,links",
    `${src}/.`,
    `${dest}/`,
  ]);
}

async function restore(args: string[]): Promise<void> {
  const f = flags(args);
  const password = await readPassword(f);
  const work = path.join(STAGING, `cli-${Date.now().toString(36)}`);
  await mkdir(work, { recursive: true });
  try {
    const env: Record<string, string> = { RESTIC_PASSWORD: password };
    // 1. 저장소 고르기: 아카이브(풀어서) 또는 환경변수의 저장소
    if (f["archive"] !== undefined) {
      const archive = f["archive"];
      if ((await stat(archive).catch(() => null)) === null)
        throw new CliError(`아카이브가 없습니다: ${archive}`);
      const checker = new ListingChecker();
      await run("tar", ["--list", "--verbose", "--numeric-owner", "-f", archive], {
        onLine: (l) => checker.add(l),
      });
      checker.finish();
      console.log("아카이브 목록 확인 완료. 푸는 중…");
      await run("tar", [
        "-xf",
        archive,
        "--no-same-owner",
        "--no-same-permissions",
        "-C",
        work,
        "repo",
      ]);
      env["RESTIC_REPOSITORY"] = path.join(work, "repo");
    } else if (f["repository"] !== undefined) {
      const repo = process.env["RESTIC_REPOSITORY"];
      if (repo === undefined || repo === "")
        throw new CliError("RESTIC_REPOSITORY 환경변수가 없습니다");
      for (const k of [
        "RESTIC_REPOSITORY",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_DEFAULT_REGION",
        "RESTIC_REST_USERNAME",
        "RESTIC_REST_PASSWORD",
      ]) {
        const v = process.env[k];
        if (v !== undefined) env[k] = v;
      }
    } else throw new CliError("--archive <파일> 또는 --repository 중 하나가 필요합니다");

    // 최신 먼저
    const snaps = parseSnapshots(
      await resticJson(
        ["snapshots", "--json", "--host", SNAPSHOT_HOST, "--tag", SNAPSHOT_TAG],
        env,
      ),
    );
    if (snaps.length === 0) throw new CliError("Desk 백업 스냅샷이 없습니다");
    const wanted = f["snapshot"] ?? "latest";
    const snap = wanted === "latest" ? snaps[0] : snaps.find((s) => s.id.startsWith(wanted));
    if (snap === undefined) throw new CliError(`스냅샷을 찾을 수 없습니다: ${wanted}`);
    console.log(`스냅샷 ${snap.id.slice(0, 8)} (${snap.time}) 을(를) 꺼내는 중…`);

    // 2. 꺼내고 호환성 확인
    const full = path.join(work, "full");
    await mkdir(full, { recursive: true });
    await resticJson(["restore", snap.id, "--target", full], env);
    const manifest: BackupManifest = backupManifestSchema.parse(
      JSON.parse(await readFile(path.join(full, SNAPSHOT_MANIFEST), "utf8")),
    );
    const compat = checkCompat(manifest, await currentLevel());
    console.log(compat.message);
    if (!compat.ok) throw new CliError("이 버전으로는 복원할 수 없습니다");
    if (manifest.masterKey.source === "env" || manifest.masterKey.source === "docker-secret")
      console.warn(
        "주의: 백업한 서버는 마스터 키를 환경변수/Docker secret으로 받았습니다. 같은 MASTER_KEY로 gateway를 띄워야 시크릿을 읽을 수 있습니다",
      );
    if (f["dry-run"] === "true") {
      console.log("dry-run: 여기서 멈춥니다 (데이터는 바뀌지 않았습니다)");
      return;
    }

    // 3. DB (한 트랜잭션)
    const deskUrl = process.env["DATABASE_URL"];
    if (deskUrl === undefined) throw new CliError("DATABASE_URL이 없습니다");
    const desk = parsePgUrl(deskUrl);
    if (!(await pgReachable(desk)))
      throw new CliError(
        "Postgres에 연결할 수 없습니다. 먼저 `docker compose up -d postgres`를 실행하세요",
      );
    console.log("데이터베이스 복원 중…");
    await pgRestore(desk, path.join(full, SNAPSHOT_WORK_DIR, "db", "desk.dump"));
    const hsUrl = process.env["HINDSIGHT_DATABASE_URL"];
    if (manifest.dbs.hindsight && hsUrl !== undefined && hsUrl !== "") {
      const hs = parsePgUrl(hsUrl);
      if (await pgReachable(hs)) {
        console.log("에이전트 메모리 DB 복원 중…");
        await pgRestore(hs, path.join(full, SNAPSHOT_WORK_DIR, "db", "hindsight.dump"));
      } else
        console.warn(
          "hindsight-postgres에 연결할 수 없어 에이전트 메모리 DB는 건너뜁니다 (memory 프로필)",
        );
    }

    // 4. 볼륨 (쓰기 가능 마운트)
    for (const src of manifest.sources) {
      const dest = path.join(SRC_ROOT, src);
      if ((await stat(dest).catch(() => null)) === null) {
        console.warn(`볼륨 ${src}가 마운트되지 않아 건너뜁니다`);
        continue;
      }
      console.log(`볼륨 ${src} 복원 중…`);
      await replaceContents(dest, path.join(full, SNAPSHOT_SRC_ROOT, src));
    }

    // 5. 설치별 토큰 파일과 검색 키 파일을 지운다: gateway가 복원된 시크릿으로 다시 쓰고, 사이드카는 그것을 기다린다
    for (const dir of await readdir(TOKENS_ROOT).catch(() => [] as string[])) {
      for (const name of await readdir(path.join(TOKENS_ROOT, dir)).catch(() => [] as string[]))
        await rm(path.join(TOKENS_ROOT, dir, name), { force: true });
    }

    // 6. 다음 기동 안내 (재인덱싱), 남은 유지보수 표시 정리
    const cfg = path.join(SRC_ROOT, "config");
    if ((await stat(cfg).catch(() => null)) !== null) {
      await rm(path.join(cfg, "maintenance.json"), { force: true });
      await writeFile(
        path.join(cfg, "restore-notice.json"),
        JSON.stringify({
          at: new Date().toISOString(),
          fromVersion: manifest.appVersion,
          originChanged: false,
          reindex: true,
        }),
        { mode: 0o600 },
      );
    }
    console.log("복원을 마쳤습니다. `docker compose up -d`로 다시 시작하세요");
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === "restore") await restore(rest);
  else {
    console.log(
      "사용법: restore --archive <파일> [--password-file <파일>] [--dry-run]\n       restore --repository [--snapshot <id>|latest] [--password-file <파일>] [--dry-run]",
    );
    process.exitCode = cmd === undefined ? 0 : 1;
  }
} catch (err) {
  console.error(err instanceof CliError ? err.message : err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
