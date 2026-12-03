import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CappedBuffer, terminate } from "./proc.ts";
import { MAX_BUNDLE_BYTES, type ExecRequest, type ExecResult } from "./protocol.ts";

// 에이전트 터미널 도구 실행 (T7.7, T7.14, ADR 038). 셸 없이 spawn하고, 명령 한 줄은 `bash -lc`로만 해석한다.
// 스킬 스크립트는 gateway가 보낸 스킬 디렉터리를 호출별 임시 폴더에 풀고 확장자에 맞는 해석기로 실행한다.

export const MAX_OUTPUT_BYTES = 256 * 1024;

export interface ExecOptions {
  home: string;
  /** 명령 한 줄 → [실행 파일, 인자] (기본 bash -lc). 테스트에서 바꾼다 */
  shell?: (command: string) => [string, string[]];
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  tmpRoot?: string;
}

const defaultShell = (command: string): [string, string[]] => ["bash", ["-lc", command]];

/** 스크립트 해석기. 모르는 확장자는 shebang이 있을 때만 직접 실행한다 */
export async function interpreterFor(file: string): Promise<[string, string[]]> {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".py") return ["python3", [file]];
  if (ext === ".sh" || ext === ".bash") return ["bash", [file]];
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".ts") return ["node", [file]];
  const head = (await readFile(file)).subarray(0, 2).toString("latin1");
  if (head === "#!") return [file, []];
  throw new Error(`실행 방법을 알 수 없는 스크립트입니다 (${ext || "확장자 없음"})`);
}

/** 번들을 dir 아래에 쓴다. 경로는 이미 zod로 검증했지만 dir 밖으로 나가지 않는지 다시 확인한다 */
export async function writeBundle(
  dir: string,
  files: Array<{ path: string; data: string }>,
): Promise<void> {
  let total = 0;
  for (const f of files) {
    const buf = Buffer.from(f.data, "base64");
    total += buf.length;
    if (total > MAX_BUNDLE_BYTES) throw new Error("스킬 파일이 4MB를 넘습니다");
    const target = path.resolve(dir, ...f.path.split("/"));
    const rel = path.relative(dir, target);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel))
      throw new Error("스킬 디렉터리 밖 경로");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, buf, { mode: 0o600, flag: "wx" });
  }
}

function run(
  file: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutSec: number; signal?: AbortSignal },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const out = new CappedBuffer(MAX_OUTPUT_BYTES);
    const err = new CappedBuffer(MAX_OUTPUT_BYTES);
    let timedOut = false;
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      shell: false,
      windowsHide: true,
    });
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    const timer = setTimeout(() => {
      timedOut = true;
      terminate(child);
    }, opts.timeoutSec * 1000);
    const onAbort = () => terminate(child);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: Error) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode: code,
        signal,
        stdout: out.text(),
        stderr: spawnError === undefined ? err.text() : `${err.text()}${spawnError.message}`,
        timedOut,
        truncated: out.truncated || err.truncated,
        durationMs: Date.now() - started,
      });
    };
    child.once("error", (e) => finish(null, null, e));
    child.once("close", (code, signal) => finish(code, signal));
  });
}

export async function runExec(req: ExecRequest, opts: ExecOptions): Promise<ExecResult> {
  const env: NodeJS.ProcessEnv = { ...(opts.env ?? process.env), HOME: opts.home };
  if (req.kind === "shell") {
    const [file, args] = (opts.shell ?? defaultShell)(req.command);
    return run(file, args, {
      cwd: opts.home,
      env,
      timeoutSec: req.timeoutSec,
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    });
  }
  const root = await mkdtemp(path.join(opts.tmpRoot ?? tmpdir(), "desk-skill-"));
  try {
    const skillDir = path.join(root, req.skill);
    await mkdir(skillDir, { mode: 0o700 });
    await writeBundle(skillDir, req.files);
    const script = path.resolve(skillDir, ...req.script.split("/"));
    await chmod(script, 0o700).catch(() => {
      throw new Error("스크립트 파일이 번들에 없습니다");
    });
    const [file, pre] = await interpreterFor(script);
    return await run(file, [...pre, ...req.args], {
      cwd: opts.home,
      env: { ...env, SKILL_DIR: skillDir },
      timeoutSec: req.timeoutSec,
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
