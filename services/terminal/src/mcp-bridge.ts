import { spawn } from "node:child_process";
import type { WebSocket } from "ws";
import { terminate, watchMemory } from "./proc.ts";
import { BLOCKED_ENV, type McpSpec } from "./protocol.ts";

// MCP stdio 브리지 (T7.13, ADR 031/038) 🔒
// gateway가 WS로 보낸 JSON-RPC 메시지를 등록된 stdio 서버의 stdin에 한 줄씩 쓰고, stdout 한 줄을 WS 프레임 하나로 돌려준다.
// 실행할 명령/인자/환경변수는 요청에서 받지 않는다: 브리지가 gateway에 서버 ID로 물어 DB 등록값을 받는다.

export const MAX_LINE_BYTES = 4 * 1024 * 1024;

export interface BridgeOptions {
  home: string;
  baseEnv: NodeJS.ProcessEnv;
  /** 프로세스 그룹 RSS 상한 (Linux) */
  maxRssBytes: number;
  /** 메시지가 오가지 않으면 종료 */
  idleMs: number;
  onExit?: (info: { code: number | null; signal: string | null; reason: string }) => void;
}

/** WS close reason은 UTF-8 123바이트까지 */
export function closeReason(text: string): string {
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(out + ch) > 123) break;
    out += ch;
  }
  return out;
}

/** 등록값 환경변수를 기본 환경 위에 얹는다. 동적 링커/런타임 주입 변수는 버린다 */
export function mergeEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>, home: string) {
  const env: NodeJS.ProcessEnv = { ...base, HOME: home };
  for (const [k, v] of Object.entries(extra)) {
    if (BLOCKED_ENV.has(k.toUpperCase())) continue;
    env[k] = v;
  }
  return env;
}

export function attachMcpBridge(ws: WebSocket, spec: McpSpec, opts: BridgeOptions): void {
  const child = spawn(spec.command, spec.args, {
    cwd: opts.home,
    env: mergeEnv(opts.baseEnv, spec.env, opts.home),
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    shell: false,
    windowsHide: true,
  });
  let reason = "closed";
  let idle: NodeJS.Timeout | null = null;
  const touch = () => {
    if (idle !== null) idle.refresh();
  };
  idle = setTimeout(() => {
    reason = "idle";
    terminate(child);
  }, opts.idleMs);
  idle.unref();
  const stopWatch = watchMemory(child, opts.maxRssBytes, () => {
    reason = "memory";
    terminate(child, 1000);
  });

  // stdout: 줄 단위 → WS 프레임
  let pending: Buffer[] = [];
  let pendingSize = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    touch();
    let start = 0;
    for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, start)) {
      pending.push(chunk.subarray(start, i));
      const line = Buffer.concat(pending).toString("utf8").replace(/\r$/, "");
      pending = [];
      pendingSize = 0;
      start = i + 1;
      if (line.trim() !== "" && ws.readyState === ws.OPEN) ws.send(line);
    }
    if (start < chunk.length) {
      pending.push(chunk.subarray(start));
      pendingSize += chunk.length - start;
      if (pendingSize > MAX_LINE_BYTES) {
        reason = "line too long";
        terminate(child);
      }
    }
  });
  // stderr는 서버 로그다. 시크릿이 섞일 수 있어 어디에도 보내지 않고 버린다
  child.stderr.on("data", () => undefined);

  ws.on("message", (data, isBinary) => {
    touch();
    if (isBinary) return;
    const text = Buffer.isBuffer(data)
      ? data.toString("utf8")
      : Array.isArray(data)
        ? Buffer.concat(data).toString("utf8")
        : Buffer.from(data).toString("utf8");
    // stdio 프레이밍: 메시지 하나 = 줄 하나. 줄바꿈이 든 메시지는 프레이밍을 깨므로 받지 않는다
    if (text.includes("\n") || text.length > MAX_LINE_BYTES) return;
    if (child.stdin.writable) child.stdin.write(`${text}\n`);
  });
  ws.on("close", () => {
    if (reason === "closed") reason = "client closed";
    terminate(child);
  });
  child.stdin.on("error", () => undefined);

  let ended = false;
  const onEnd = (code: number | null, signal: NodeJS.Signals | null, spawnError?: Error) => {
    if (ended) return;
    ended = true;
    if (idle !== null) clearTimeout(idle);
    stopWatch();
    if (spawnError !== undefined) reason = "spawn failed";
    opts.onExit?.({ code, signal, reason });
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
      const why =
        spawnError !== undefined
          ? "MCP 서버를 실행할 수 없습니다 (명령을 확인하세요)"
          : reason === "memory"
            ? "메모리 제한을 넘어 종료했습니다"
            : reason === "idle"
              ? "유휴 시간 초과"
              : `MCP 서버가 종료됐습니다 (code ${code ?? signal ?? "?"})`;
      ws.close(4000, closeReason(why));
    }
  };
  child.once("error", (e) => onEnd(null, null, e));
  child.once("exit", (code, signal) => onEnd(code, signal));
}
