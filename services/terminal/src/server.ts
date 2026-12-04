import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { runExec, type ExecOptions } from "./exec.ts";
import { attachMcpBridge } from "./mcp-bridge.ts";
import { execRequest, ptyQuery, SERVER_ID, type McpSpec } from "./protocol.ts";
import { attachPty, type SpawnPty } from "./pty.ts";

// terminal 서비스 HTTP/WS 서버 (T7.1, T7.13, ADR 038) 🔒
// 모든 요청은 gateway의 내부 토큰(Bearer)이 있어야 한다. /health만 예외 (compose healthcheck).

export interface TerminalLimits {
  maxPty: number;
  maxMcp: number;
  maxExec: number;
  mcpMaxRssBytes: number;
  mcpIdleMs: number;
}

export const DEFAULT_LIMITS: TerminalLimits = {
  maxPty: 8,
  maxMcp: 8,
  maxExec: 4,
  mcpMaxRssBytes: 1024 * 1024 * 1024,
  mcpIdleMs: 10 * 60_000,
};

export interface TerminalServerOptions {
  token: string;
  home: string;
  spawnPty: SpawnPty;
  /** gateway에 서버 ID로 stdio MCP 실행 정보를 묻는다. 없으면 null */
  fetchMcpSpec: (serverId: string) => Promise<McpSpec | null>;
  limits?: Partial<TerminalLimits>;
  /** 셸과 자식 프로세스의 기본 환경 */
  env: Record<string, string>;
  shell?: ExecOptions["shell"];
  log?: (obj: Record<string, unknown>, msg: string) => void;
}

const MAX_EXEC_BODY = 8 * 1024 * 1024;

export function bearerMatches(header: string | undefined, token: string): boolean {
  if (header === undefined) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (m === null) return false;
  const a = Buffer.from(m[1] ?? "");
  const b = Buffer.from(token);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function reject(socket: Duplex, status: number, text: string) {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
    size += b.length;
    if (size > max) throw new Error("too large");
    chunks.push(b);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createTerminalServer(opts: TerminalServerOptions): {
  server: Server;
  stats: () => { pty: number; mcp: number; exec: number };
} {
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const log = opts.log ?? (() => undefined);
  const active = { pty: 0, mcp: 0, exec: 0 };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://terminal");
      if (url.pathname === "/health" && req.method === "GET")
        return json(res, 200, { ok: true, ...active });
      if (!bearerMatches(req.headers.authorization, opts.token))
        return json(res, 401, { error: "unauthorized" });
      if (url.pathname === "/exec" && req.method === "POST") {
        let raw: unknown;
        try {
          raw = await readJson(req, MAX_EXEC_BODY);
        } catch {
          return json(res, 400, { error: "invalid body" });
        }
        const parsed = execRequest.safeParse(raw);
        if (!parsed.success) return json(res, 400, { error: "invalid request" });
        if (active.exec >= limits.maxExec) return json(res, 429, { error: "too many" });
        active.exec++;
        const ac = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) ac.abort();
        });
        try {
          const r = await runExec(parsed.data, {
            home: opts.home,
            env: opts.env,
            signal: ac.signal,
            ...(opts.shell === undefined ? {} : { shell: opts.shell }),
          });
          log({ kind: parsed.data.kind, exitCode: r.exitCode, ms: r.durationMs }, "exec done");
          return json(res, 200, r);
        } catch (err) {
          return json(res, 400, { error: err instanceof Error ? err.message : "exec failed" });
        } finally {
          active.exec--;
        }
      }
      return json(res, 404, { error: "not found" });
    })().catch(() => json(res, 500, { error: "internal" }));
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => undefined);
    void (async () => {
      const url = new URL(req.url ?? "/", "http://terminal");
      if (!bearerMatches(req.headers.authorization, opts.token))
        return reject(socket, 401, "Unauthorized");
      if (url.pathname === "/pty") {
        const q = ptyQuery.safeParse(Object.fromEntries(url.searchParams));
        if (!q.success) return reject(socket, 400, "Bad Request");
        if (active.pty >= limits.maxPty) return reject(socket, 429, "Too Many Requests");
        if (socket.destroyed) return undefined;
        active.pty++;
        wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          log({ pty: active.pty }, "pty open");
          attachPty(
            ws,
            opts.spawnPty,
            { cols: q.data.cols, rows: q.data.rows, home: opts.home, env: opts.env },
            () => {
              active.pty--;
              log({ pty: active.pty }, "pty closed");
            },
          );
        });
        return undefined;
      }
      if (url.pathname === "/mcp") {
        const id = url.searchParams.get("server") ?? "";
        if (!SERVER_ID.test(id)) return reject(socket, 400, "Bad Request");
        if (active.mcp >= limits.maxMcp) return reject(socket, 429, "Too Many Requests");
        active.mcp++;
        let spec: McpSpec | null = null;
        try {
          spec = await opts.fetchMcpSpec(id);
        } catch {
          spec = null;
        }
        if (spec === null || socket.destroyed) {
          active.mcp--;
          return reject(socket, 404, "Not Found");
        }
        const s = spec;
        wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          log({ server: id, mcp: active.mcp }, "mcp bridge open");
          attachMcpBridge(ws, s, {
            home: opts.home,
            baseEnv: opts.env,
            maxRssBytes: limits.mcpMaxRssBytes,
            idleMs: limits.mcpIdleMs,
            onExit: (info) => {
              active.mcp--;
              log({ server: id, ...info }, "mcp bridge closed");
            },
          });
        });
        return undefined;
      }
      return reject(socket, 404, "Not Found");
    })().catch(() => reject(socket, 500, "Internal Server Error"));
  });

  return { server, stats: () => ({ ...active }) };
}
