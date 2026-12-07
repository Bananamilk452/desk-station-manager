import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { buildRepo, type RepoRoots } from "./repo.ts";
import type { RepoSpec } from "./contract.ts";

// 외부 명령(restic, pg_dump, psql, tar) 실행. 비밀 값은 환경변수로만 넘기고 출력에서 가린다 🔒

export const RESTIC_EXIT = {
  ok: 0,
  incomplete: 3,
  missing: 10,
  locked: 11,
  wrongPassword: 12,
} as const;

export class CommandError extends Error {
  override name = "CommandError";
  readonly exitCode: number | null;
  readonly kind: "missing" | "locked" | "wrong_password" | "failed";
  constructor(message: string, exitCode: number | null) {
    super(message);
    this.exitCode = exitCode;
    this.kind =
      exitCode === RESTIC_EXIT.missing
        ? "missing"
        : exitCode === RESTIC_EXIT.locked
          ? "locked"
          : exitCode === RESTIC_EXIT.wrongPassword
            ? "wrong_password"
            : "failed";
  }
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 출력에서 비밀 값을 지운다 */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join("***");
  return out;
}

const MAX_CAPTURE = 4 * 1024 * 1024;

export interface RunOptions {
  env?: Record<string, string>;
  cwd?: string;
  /** 줄 단위 stdout 처리 (있으면 stdout을 모으지 않는다) */
  onLine?: (line: string) => void;
  /** stdin으로 보낼 내용 */
  stdin?: string;
  signal?: AbortSignal;
  /** 출력/오류 메시지에서 가릴 값 */
  secrets?: readonly string[];
  /** 이 코드들은 실패로 보지 않는다 */
  okCodes?: readonly number[];
}

/** 명령 실행. PATH/HOME/TMPDIR만 물려주고 나머지 서비스 환경(토큰 파일 경로 등)은 넘기지 않는다 */
export function run(
  cmd: string,
  args: readonly string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = {
      PATH: process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: process.env["BACKUP_TMP"] ?? "/tmp",
      TMPDIR: process.env["BACKUP_TMP"] ?? "/tmp",
      LANG: "C.UTF-8",
      ...opts.env,
    };
    const child = spawn(cmd, args, {
      env,
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    });
    let stdout = "";
    let stderr = "";
    if (opts.onLine !== undefined) {
      const onLine = opts.onLine;
      createInterface({ input: child.stdout }).on("line", (l) => onLine(l));
    } else {
      child.stdout.on("data", (d: Buffer) => {
        if (stdout.length < MAX_CAPTURE) stdout += d.toString("utf8");
      });
    }
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += d.toString("utf8");
    });
    child.on("error", (err) => reject(new CommandError(`${cmd} 실행 실패: ${err.message}`, null)));
    child.on("close", (code) => {
      const c = code ?? -1;
      const secrets = opts.secrets ?? [];
      const result = { code: c, stdout, stderr: scrub(stderr, secrets) };
      if (c === 0 || (opts.okCodes ?? []).includes(c)) resolve(result);
      else reject(new CommandError(lastLines(result.stderr) || `${cmd} 종료 코드 ${c}`, c));
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

function lastLines(text: string): string {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .slice(-3)
    .join(" / ")
    .slice(0, 600);
}

export interface ResticContext {
  roots: RepoRoots;
  cacheDir: string;
  tmpDir: string;
  bin?: string;
}

/** 저장소 하나에 restic 명령을 실행한다. 임시 파일(SFTP 키)은 호출이 끝나면 지운다 */
export async function restic(
  ctx: ResticContext,
  repo: RepoSpec,
  password: string,
  args: readonly string[],
  opts: Omit<RunOptions, "env" | "secrets"> & {
    env?: Record<string, string>;
    extraSecrets?: string[];
    /** `restic copy`/`init --from-repo`의 원본 저장소 (같은 백업 암호) */
    fromRepo?: RepoSpec;
  } = {},
): Promise<RunResult> {
  const inv = buildRepo(repo, ctx.roots);
  const from = opts.fromRepo === undefined ? null : buildRepo(opts.fromRepo, ctx.roots);
  const dir = path.join(ctx.tmpDir, `r-${randomBytes(8).toString("hex")}`);
  const secrets = [
    password,
    ...Object.values(inv.env),
    ...Object.values(from?.env ?? {}),
    ...(opts.extraSecrets ?? []),
  ];
  try {
    const files: Record<string, string> = { ...inv.files };
    let options = inv.options;
    if (from !== null) {
      for (const [n, c] of Object.entries(from.files)) files[`from_${n}`] = c;
      options = [
        ...options,
        ...from.options.map((o) => o.replace(/\{\{file:([a-z_]+)\}\}/g, "{{file:from_$1}}")),
      ];
    }
    if (Object.keys(files).length > 0) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const [name, content] of Object.entries(files))
        await writeFile(path.join(dir, name), content, { mode: 0o600 });
      options = options.map((o) =>
        o.replace(/\{\{file:([a-z_]+)\}\}/g, (_m, n: string) => path.join(dir, n)),
      );
    }
    return await run(ctx.bin ?? "restic", [...options.flatMap((o) => ["-o", o]), ...args], {
      ...opts,
      env: {
        RESTIC_REPOSITORY: inv.repository,
        RESTIC_PASSWORD: password,
        RESTIC_CACHE_DIR: ctx.cacheDir,
        RESTIC_PROGRESS_FPS: "1",
        ...(from === null
          ? {}
          : { RESTIC_FROM_REPOSITORY: from.repository, RESTIC_FROM_PASSWORD: password }),
        ...from?.env,
        ...inv.env,
        ...opts.env,
      },
      secrets,
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
