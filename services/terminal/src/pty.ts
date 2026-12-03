import type { WebSocket } from "ws";
import { ptyClientMessage, type PtyServerMessage } from "./protocol.ts";

// 대화형 셸 (T7.1, T7.5). node-pty를 직접 import하지 않고 spawn 함수를 받는다 (테스트에서 가짜 pty).

export interface PtyLike {
  onData: (cb: (data: string) => void) => unknown;
  onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => unknown;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: (signal?: string) => void;
}

export type SpawnPty = (opts: {
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}) => PtyLike;

export function textOf(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data) && data.every((d) => Buffer.isBuffer(d)))
    return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return null;
}

export function attachPty(
  ws: WebSocket,
  spawnPty: SpawnPty,
  opts: { cols: number; rows: number; home: string; env: Record<string, string> },
  onEnd: () => void,
): void {
  const send = (m: PtyServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
  };
  let pty: PtyLike;
  try {
    pty = spawnPty({ cols: opts.cols, rows: opts.rows, cwd: opts.home, env: opts.env });
  } catch {
    send({ type: "exit", code: null, reason: "셸을 시작할 수 없습니다" });
    ws.close(1011, "spawn failed");
    onEnd();
    return;
  }
  let alive = true;
  // 출력은 짧게 묶어 보낸다 (프레임 수를 줄인다)
  let buf = "";
  let flush: NodeJS.Timeout | null = null;
  pty.onData((d) => {
    buf += d;
    if (buf.length > 64 * 1024) {
      send({ type: "output", data: buf });
      buf = "";
    } else
      flush ??= setTimeout(() => {
        flush = null;
        if (buf !== "") send({ type: "output", data: buf });
        buf = "";
      }, 8);
  });
  pty.onExit((e) => {
    alive = false;
    if (flush !== null) clearTimeout(flush);
    if (buf !== "") send({ type: "output", data: buf });
    send({ type: "exit", code: e.exitCode });
    ws.close(1000, "exit");
    onEnd();
  });
  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    const text = textOf(data);
    if (text === null) return;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const m = ptyClientMessage.safeParse(raw);
    if (!m.success || !alive) return;
    if (m.data.type === "input") pty.write(m.data.data);
    else pty.resize(m.data.cols, m.data.rows);
  });
  ws.on("close", () => {
    if (alive) {
      alive = false;
      try {
        pty.kill("SIGHUP");
      } catch {
        // 이미 끝났다
      }
      onEnd();
    }
  });
}
