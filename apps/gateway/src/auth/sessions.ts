import { and, desc, eq, gt, lt, ne, schema, sql, type Database } from "@desk/db";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { RequestInfo, SessionRow } from "../context.ts";
import { hmac, randomToken } from "./tokens.ts";

// 서버 측 세션 (T1.18, SPEC 6.3). 쿠키에는 무작위 토큰만, DB에는 HMAC(세션 키, 토큰)만 저장한다.

export const SESSION_COOKIE = "desk_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/** 마지막 활동 후 이 시간이 지나면 만료 */
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60_000;
/** 재인증(step-up) 유효 시간 (T1.20) */
export const REAUTH_TTL_MS = 5 * 60_000;
const TOUCH_INTERVAL_MS = 60_000;

export type SessionMethod = "password" | "passkey" | "recovery" | "setup";

export interface SessionService {
  create: (c: Context, method: SessionMethod, req: RequestInfo) => Promise<SessionRow>;
  /** 쿠키의 토큰으로 세션을 찾는다. 만료됐으면 지우고 null */
  fromRequest: (c: Context) => Promise<SessionRow | null>;
  destroy: (c: Context, session: SessionRow | null) => Promise<void>;
  markReauth: (sessionId: string) => Promise<Date>;
  isReauthValid: (session: SessionRow, now?: number) => boolean;
  list: () => Promise<SessionRow[]>;
  revoke: (id: string) => Promise<boolean>;
  revokeAll: (exceptId?: string) => Promise<number>;
}

/** Secure 플래그: HTTPS 또는 localhost(브라우저가 Secure 쿠키를 허용)에서 켠다. 평문 HTTP LAN 접속에서는 끌 수밖에 없다 (ADR 007). */
export function cookieOptions(req: RequestInfo, maxAgeSec: number) {
  return {
    httpOnly: true,
    secure: req.secureContext,
    sameSite: "Strict" as const,
    path: "/",
    maxAge: maxAgeSec,
  };
}

export function createSessionService(
  db: Database,
  sessionKey: Buffer,
  now: () => number = Date.now,
): SessionService {
  const idOf = (token: string) => hmac(sessionKey, `session.${token}`);

  return {
    create: async (c, method, req) => {
      const token = randomToken(32);
      const [row] = await db
        .insert(schema.sessions)
        .values({
          id: idOf(token),
          method,
          ip: req.ip,
          userAgent: req.userAgent,
          expiresAt: new Date(now() + SESSION_TTL_MS),
          // 로그인 직후는 방금 자격을 확인했으므로 재인증된 상태로 본다.
          reauthAt: new Date(now()),
        })
        .returning();
      if (row === undefined) throw new Error("session insert failed");
      setCookie(c, SESSION_COOKIE, token, cookieOptions(req, SESSION_TTL_MS / 1000));
      return row;
    },
    fromRequest: async (c) => {
      const token = getCookie(c, SESSION_COOKIE);
      if (token === undefined || token.length < 20 || token.length > 100) return null;
      const id = idOf(token);
      const row = await db.query.sessions.findFirst({ where: eq(schema.sessions.id, id) });
      if (row === undefined) return null;
      const t = now();
      if (row.expiresAt.getTime() <= t || row.lastSeenAt.getTime() + SESSION_IDLE_MS <= t) {
        await db.delete(schema.sessions).where(eq(schema.sessions.id, id));
        return null;
      }
      if (t - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
        await db
          .update(schema.sessions)
          .set({ lastSeenAt: new Date(t) })
          .where(eq(schema.sessions.id, id));
      }
      return row;
    },
    destroy: async (c, session) => {
      if (session !== null)
        await db.delete(schema.sessions).where(eq(schema.sessions.id, session.id));
      deleteCookie(c, SESSION_COOKIE, { path: "/" });
    },
    markReauth: async (sessionId) => {
      const at = new Date(now());
      await db
        .update(schema.sessions)
        .set({ reauthAt: at })
        .where(eq(schema.sessions.id, sessionId));
      return at;
    },
    isReauthValid: (session, t = now()) =>
      session.reauthAt !== null && t - session.reauthAt.getTime() < REAUTH_TTL_MS,
    list: async () => {
      await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date(now())));
      return db
        .select()
        .from(schema.sessions)
        .where(gt(schema.sessions.lastSeenAt, new Date(now() - SESSION_IDLE_MS)))
        .orderBy(desc(schema.sessions.lastSeenAt));
    },
    revoke: async (id) => {
      const res = await db
        .delete(schema.sessions)
        .where(eq(schema.sessions.id, id))
        .returning({ id: schema.sessions.id });
      return res.length > 0;
    },
    revokeAll: async (exceptId) => {
      const res = await db
        .delete(schema.sessions)
        .where(exceptId === undefined ? sql`true` : and(ne(schema.sessions.id, exceptId)))
        .returning({ id: schema.sessions.id });
      return res.length;
    },
  };
}
