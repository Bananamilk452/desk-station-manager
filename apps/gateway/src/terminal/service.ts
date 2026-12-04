import { randomBytes } from "node:crypto";
import {
  AppError,
  ErrorCode,
  terminalClientMessageSchema,
  terminalSettingsSchema,
  type TerminalSettings,
  type TerminalStatus,
} from "@desk/shared";
import type { WebSocket } from "ws";
import type { RequestInfo } from "../context.ts";
import type { AuditService } from "../core/audit.ts";
import type { Logger } from "../logger.ts";
import type { TerminalClient } from "./client.ts";

// 터미널 세션 (T7.3, T7.4, ADR 038) 🔒
// 1) 브라우저가 재인증 후 POST /api/terminal/sessions → 60초짜리 1회용 티켓 (로그인 세션에 묶임)
// 2) WS /api/terminal/ws?ticket= 업그레이드: 쿠키 세션 + Origin + 티켓을 확인하고 terminal 서비스 /pty에 잇는다
// 세션 시작/끝(길이, 바이트, 끝난 이유)과 스포트라이트 `!` 명령은 감사 로그에 남긴다. 키 입력 원문은 남기지 않는다.

export const TERMINAL_MODULE_ID = "terminal";
export const TICKET_TTL_MS = 60_000;
const ALIVE_CHECK_MS = 30_000;

export interface TicketData {
  sessionId: string;
  cols: number;
  rows: number;
  /** 스포트라이트 `!` 한 줄 명령 (세션이 열리면 gateway가 입력한다) */
  run: string | null;
  expiresAt: number;
}

export interface BrowserSocket {
  send: (text: string) => void;
  close: (code?: number, reason?: string) => void;
}

export interface TerminalService {
  configured: boolean;
  settings: () => Promise<TerminalSettings>;
  status: () => Promise<TerminalStatus>;
  issueTicket: (
    sessionId: string,
    opts: { cols: number; rows: number; run?: string | null },
    req?: RequestInfo | null,
  ) => Promise<{ ticket: string; expiresAt: string }>;
  /** 1회용: 한 번 꺼내면 지운다. 만료됐거나 다른 로그인 세션이면 null */
  consumeTicket: (ticket: string, sessionId: string) => TicketData | null;
  attach: (
    t: TicketData,
    browser: BrowserSocket,
    req?: RequestInfo | null,
  ) => { onMessage: (text: string) => void; onClose: () => void };
  activeCount: () => number;
  closeAll: () => void;
}

/** 한 줄 명령: 줄바꿈/제어 문자를 빼고 앞뒤 공백을 지운다 */
export function sanitizeRunCommand(run: string): string {
  // oxlint-disable-next-line no-control-regex
  const oneLine = run.replace(/[\u0000-\u001f\u007f]+/g, " ");
  return oneLine.replace(/ {2,}/g, " ").trim();
}

export function createTerminalService(deps: {
  client: TerminalClient | null;
  settings: () => Promise<Record<string, unknown>>;
  audit: AuditService;
  logger: Logger;
  /** 로그인 세션이 아직 살아 있는가 (원격 로그아웃 시 터미널도 닫는다) */
  sessionAlive: (sessionId: string) => Promise<boolean>;
  now?: () => number;
}): TerminalService {
  const now = deps.now ?? Date.now;
  const tickets = new Map<string, TicketData>();
  const sessions = new Set<{ close: (reason: string) => void }>();

  const settings = async () => terminalSettingsSchema.parse(await deps.settings());

  const prune = () => {
    const t = now();
    for (const [k, v] of tickets) if (v.expiresAt <= t) tickets.delete(k);
  };
  const inUse = () => {
    prune();
    return sessions.size + tickets.size;
  };

  return {
    configured: deps.client !== null,
    settings,
    status: async () => {
      const s = await settings();
      return {
        configured: deps.client !== null,
        enabled: s.enabled,
        reachable: deps.client === null ? false : await deps.client.health(),
        active: sessions.size,
        maxSessions: s.maxSessions,
        idleMinutes: s.idleMinutes,
      };
    },

    issueTicket: async (sessionId, opts, req) => {
      if (deps.client === null)
        throw new AppError(ErrorCode.Unavailable, "터미널 서비스가 구성되지 않았습니다");
      const s = await settings();
      if (!s.enabled) throw new AppError(ErrorCode.Forbidden, "터미널이 꺼져 있습니다 (설정)");
      if (inUse() >= s.maxSessions)
        throw new AppError(
          ErrorCode.Conflict,
          `동시 터미널 세션은 ${s.maxSessions}개까지입니다. 다른 터미널 창을 닫아 주세요`,
        );
      const ticket = randomBytes(32).toString("base64url");
      const run = opts.run == null ? null : sanitizeRunCommand(opts.run) || null;
      const data: TicketData = {
        sessionId,
        cols: opts.cols,
        rows: opts.rows,
        run,
        expiresAt: now() + TICKET_TTL_MS,
      };
      tickets.set(ticket, data);
      if (run !== null)
        await deps.audit.record({
          action: "terminal.run",
          target: run.slice(0, 500),
          req: req ?? null,
          sessionId,
        });
      return { ticket, expiresAt: new Date(data.expiresAt).toISOString() };
    },

    consumeTicket: (ticket, sessionId) => {
      const t = tickets.get(ticket);
      if (t === undefined) return null;
      tickets.delete(ticket);
      if (t.expiresAt <= now() || t.sessionId !== sessionId) return null;
      return t;
    },

    attach: (t, browser, req) => {
      const client = deps.client;
      const started = now();
      let bytesIn = 0;
      let bytesOut = 0;
      let reason = "closed";
      let closed = false;
      let upstream: WebSocket | null = null;
      const queue: string[] = [];
      let idle: NodeJS.Timeout | null = null;
      let alive: NodeJS.Timeout | null = null;

      const exit = (why: string) => {
        try {
          browser.send(JSON.stringify({ type: "exit", code: null, reason: why }));
        } catch {
          // 이미 닫혔다
        }
      };
      const handle = {
        close: (why: string) => {
          if (closed) return;
          closed = true;
          reason = why;
          sessions.delete(handle);
          if (idle !== null) clearTimeout(idle);
          if (alive !== null) clearInterval(alive);
          upstream?.close();
          try {
            browser.close(1000, "closed");
          } catch {
            // 이미 닫혔다
          }
          void deps.audit.record({
            action: "terminal.session.end",
            req: req ?? null,
            sessionId: t.sessionId,
            meta: { durationSec: Math.round((now() - started) / 1000), bytesIn, bytesOut, reason },
          });
        },
      };
      sessions.add(handle);
      void deps.audit.record({
        action: "terminal.session.start",
        req: req ?? null,
        sessionId: t.sessionId,
        meta: { cols: t.cols, rows: t.rows, run: t.run !== null },
      });

      void settings().then((s) => {
        if (closed) return;
        const ms = s.idleMinutes * 60_000;
        idle = setTimeout(() => {
          exit(`${s.idleMinutes}분 동안 입력이 없어 세션을 닫았습니다`);
          handle.close("idle");
        }, ms);
        idle.unref();
      });
      const touch = () => idle?.refresh();
      alive = setInterval(() => {
        void deps.sessionAlive(t.sessionId).then((ok) => {
          if (!ok) {
            exit("로그아웃되어 세션을 닫았습니다");
            handle.close("logout");
          }
        });
      }, ALIVE_CHECK_MS);
      alive.unref();

      if (client === null) {
        exit("터미널 서비스가 구성되지 않았습니다");
        handle.close("unconfigured");
      } else {
        try {
          upstream = client.openPty(t.cols, t.rows);
        } catch (err) {
          deps.logger.warn({ err }, "terminal open failed");
          exit("터미널 서비스에 연결할 수 없습니다");
          handle.close("upstream error");
        }
      }
      const up = upstream;
      if (up !== null) {
        up.on("open", () => {
          if (t.run !== null) up.send(JSON.stringify({ type: "input", data: `${t.run}\r` }));
          for (const m of queue.splice(0)) up.send(m);
        });
        up.on("message", (data: Buffer, isBinary: boolean) => {
          if (isBinary || closed) return;
          const text = data.toString("utf8");
          bytesOut += text.length;
          touch();
          browser.send(text);
        });
        up.on("unexpected-response", (_req, res) => {
          deps.logger.warn({ status: res.statusCode }, "terminal upstream rejected");
          exit(
            res.statusCode === 429
              ? "터미널 서비스의 동시 세션 수를 넘었습니다"
              : "터미널 서비스에 연결할 수 없습니다",
          );
          handle.close("upstream rejected");
        });
        up.on("error", () => {
          if (!closed) {
            exit("터미널 서비스 연결이 끊겼습니다");
            handle.close("upstream error");
          }
        });
        up.on("close", () => handle.close(reason === "closed" ? "shell exited" : reason));
      }

      return {
        onMessage: (text) => {
          if (closed) return;
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            return;
          }
          const m = terminalClientMessageSchema.safeParse(raw);
          if (!m.success) return;
          if (m.data.type === "input") {
            bytesIn += m.data.data.length;
            touch();
          }
          const out = JSON.stringify(m.data);
          if (up !== null && up.readyState === up.OPEN) up.send(out);
          else if (queue.length < 100) queue.push(out);
        },
        onClose: () => handle.close("client closed"),
      };
    },

    activeCount: () => sessions.size,
    closeAll: () => {
      for (const s of sessions) s.close("shutdown");
    },
  };
}
