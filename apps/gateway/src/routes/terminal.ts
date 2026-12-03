import { AppError, ErrorCode } from "@desk/shared";
import { Hono, type MiddlewareHandler } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { WebSocket } from "ws";
import { z } from "zod";
import type { AppEnv, RequestInfo } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth, requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";
import type { TicketData } from "../terminal/service.ts";

// 터미널 API (T7.3, T7.5, T7.7) 🔒. 세션 시작은 재인증, WS는 쿠키 세션 + Origin + 1회용 티켓.

export type NodeUpgradeWebSocket = UpgradeWebSocket<WebSocket, { onError: (err: unknown) => void }>;

/** WS 업그레이드 요청의 Origin이 자기 자신(또는 설정한 공개 주소)인가. 브라우저 WS는 CORS가 없어 직접 막아야 한다 (CSWSH) */
export function wsOriginAllowed(origin: string | undefined, allowed: string[]): boolean {
  if (origin === undefined || origin === "" || origin === "null") return false;
  let o: string;
  try {
    o = new URL(origin).origin;
  } catch {
    return false;
  }
  return allowed.some((a) => a === o);
}

export function terminalRoutes(core: Core, upgradeWebSocket: NodeUpgradeWebSocket) {
  const t = core.terminal;
  // 검사를 통과한 업그레이드 요청 → 티켓 (upgradeWebSocket 콜백에서 꺼낸다)
  const passed = new WeakMap<Request, { ticket: TicketData; req: RequestInfo }>();

  const wsGate: MiddlewareHandler<AppEnv> = async (c, next) => {
    const session = requireSession(c);
    const allowed = [c.var.req.selfOrigin, await core.publicOrigin()].filter(
      (o): o is string => o !== null,
    );
    if (!wsOriginAllowed(c.req.header("origin"), allowed))
      throw new AppError(ErrorCode.Forbidden, "허용되지 않은 출처의 요청입니다");
    const ticket = c.req.query("ticket") ?? "";
    const data = /^[A-Za-z0-9_-]{43}$/.test(ticket) ? t.consumeTicket(ticket, session.id) : null;
    if (data === null)
      throw new AppError(ErrorCode.Unauthorized, "터미널 티켓이 없거나 만료됐습니다");
    passed.set(c.req.raw, { ticket: data, req: c.var.req });
    await next();
  };

  return new Hono<AppEnv>()
    .get("/status", async (c) => c.json(await t.status()))
    .post(
      "/sessions",
      requireReauth(core),
      validate(
        "json",
        z.object({
          cols: z.number().int().min(2).max(1000).default(80),
          rows: z.number().int().min(1).max(500).default(24),
          run: z.string().max(4000).nullable().optional(),
        }),
      ),
      async (c) => {
        const session = requireSession(c);
        const body = c.req.valid("json");
        return c.json(
          await t.issueTicket(
            session.id,
            { cols: body.cols, rows: body.rows, run: body.run ?? null },
            c.var.req,
          ),
        );
      },
    )
    .get(
      "/ws",
      wsGate,
      upgradeWebSocket((c) => {
        const gate = passed.get(c.req.raw);
        let h: { onMessage: (text: string) => void; onClose: () => void } | null = null;
        return {
          onOpen: (_evt, ws) => {
            if (gate === undefined) {
              ws.close(1008, "forbidden");
              return;
            }
            h = t.attach(
              gate.ticket,
              {
                send: (text) => ws.send(text),
                close: (code, reason) => ws.close(code, reason),
              },
              gate.req,
            );
          },
          onMessage: (evt) => {
            if (typeof evt.data === "string") h?.onMessage(evt.data);
          },
          onClose: () => h?.onClose(),
          onError: () => h?.onClose(),
        };
      }),
    );
}
