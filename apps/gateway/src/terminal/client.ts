import { terminalExecResultSchema, type TerminalExecResult } from "@desk/shared";
import { WebSocket } from "ws";

// terminal 서비스 클라이언트 (ADR 038). 내부 토큰(Bearer)으로 부른다. 토큰 값은 오류 메시지에 넣지 않는다.

export type TerminalExecRequest =
  | { kind: "shell"; command: string; timeoutSec: number }
  | {
      kind: "script";
      skill: string;
      files: Array<{ path: string; data: string }>;
      script: string;
      args: string[];
      timeoutSec: number;
    };

export interface TerminalClient {
  health: () => Promise<boolean>;
  exec: (req: TerminalExecRequest, signal?: AbortSignal) => Promise<TerminalExecResult>;
  openPty: (cols: number, rows: number) => WebSocket;
  /** stdio MCP 브리지. 서버 ID만 보낸다 (명령은 terminal이 gateway 콜백으로 조회) */
  openMcp: (serverId: string) => WebSocket;
}

export function createTerminalClient(cfg: {
  url: string;
  token: () => string | null;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}): TerminalClient {
  const base = cfg.url.replace(/\/+$/, "");
  const wsBase = base.replace(/^http/, "ws");
  const f = cfg.fetchFn ?? fetch;
  const auth = () => {
    const t = cfg.token();
    if (t === null) throw new Error("terminal 토큰이 없습니다");
    return { authorization: `Bearer ${t}` };
  };
  const open = (path: string) =>
    new WebSocket(`${wsBase}${path}`, {
      headers: auth(),
      handshakeTimeout: 10_000,
      maxPayload: 8 * 1024 * 1024,
      followRedirects: false,
    });
  return {
    health: async () => {
      try {
        const res = await f(`${base}/health`, { signal: AbortSignal.timeout(3000) });
        return res.ok;
      } catch {
        return false;
      }
    },
    exec: async (req, signal) => {
      let res: Response;
      try {
        res = await f(`${base}/exec`, {
          method: "POST",
          headers: { ...auth(), "content-type": "application/json" },
          body: JSON.stringify(req),
          redirect: "error",
          signal: AbortSignal.any([
            ...(signal === undefined ? [] : [signal]),
            AbortSignal.timeout((req.timeoutSec + 15) * 1000),
          ]),
        });
      } catch {
        throw new Error("터미널 서비스에 연결할 수 없습니다");
      }
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          body !== null &&
          typeof body === "object" &&
          "error" in body &&
          typeof body.error === "string"
            ? body.error
            : `HTTP ${res.status}`;
        throw new Error(`터미널 실행 실패: ${msg.slice(0, 200)}`);
      }
      const parsed = terminalExecResultSchema.safeParse(body);
      if (!parsed.success) throw new Error("터미널 응답 형식 오류");
      return parsed.data;
    },
    openPty: (cols, rows) => open(`/pty?cols=${cols}&rows=${rows}`),
    openMcp: (serverId) => open(`/mcp?server=${encodeURIComponent(serverId)}`),
  };
}
