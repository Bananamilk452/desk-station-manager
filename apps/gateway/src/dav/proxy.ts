import { Hono, type Context } from "hono";
import { LoginLimiter } from "../auth/rate-limit.ts";
import type { AppEnv } from "../context.ts";
import type { Logger } from "../logger.ts";
import { DAV_USERNAME, type DavPasswordService } from "./passwords.ts";

// Gateway `/dav/*` → 내부 Radicale 프록시 (T3.11, ADR 020).
// - 웹 세션이 아니라 HTTP Basic(사용자 `desk` + 앱 비밀번호)으로 인증한다. 폰의 DAVx⁵ 등이 쓴다.
// - Radicale은 `auth type = http_x_remote_user`로 돌고 internal 네트워크에만 있다. gateway만 X-Remote-User를 붙인다.
// - 클라이언트가 보낸 인증/쿠키/X-Remote-User/X-Script-Name 헤더는 버린다.

export const DAV_PREFIX = "/dav";
const REALM = 'Basic realm="Desk Station DAV", charset="UTF-8"';

/** 요청에서 Radicale로 넘기지 않는 헤더 */
const DROP_REQUEST = new Set([
  "authorization",
  "cookie",
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization",
  "x-remote-user",
  "remote-user",
  "x-script-name",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
  "content-length",
]);
/** 응답에서 브라우저/클라이언트로 넘기지 않는 헤더 */
const DROP_RESPONSE = new Set([
  "set-cookie",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-encoding",
  "content-length",
  "www-authenticate",
]);

export function parseBasicAuth(header: string | undefined): { user: string; pass: string } | null {
  if (header === undefined) return null;
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (m?.[1] === undefined) return null;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  const i = decoded.indexOf(":");
  if (i < 0) return null;
  return { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
}

/** `/dav/...` 요청 경로를 Radicale 경로로 바꾼다. 경로 탈출(`..`, 인코딩된 슬래시)은 거부한다. */
export function upstreamPath(pathname: string): string | null {
  if (pathname !== DAV_PREFIX && !pathname.startsWith(`${DAV_PREFIX}/`)) return null;
  const rest = pathname.slice(DAV_PREFIX.length) || "/";
  if (/%2f|%5c|%00/i.test(rest) || rest.includes("\\")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (decoded.split("/").some((seg) => seg === ".." || seg === ".")) return null;
  // 다른 사용자 컬렉션 접근은 Radicale rights(owner_only)가 막지만, 여기서도 /desk/ 아래와 루트만 허용한다.
  if (rest !== "/" && !rest.startsWith(`/${DAV_USERNAME}/`) && rest !== `/${DAV_USERNAME}`)
    return null;
  return rest;
}

export interface DavProxyDeps {
  radicaleUrl: string | null;
  passwords: DavPasswordService;
  logger: Logger;
  limiter?: LoginLimiter;
  fetchFn?: (input: string, init: RequestInit) => Promise<Response>;
  onAuthFailure?: (ip: string | null, count: number) => void;
}

/** DAV 클라이언트는 동기화마다 요청을 많이 보낸다. 성공 요청은 세지 않고, 실패만 지수 백오프로 막는다. */
export function davLimiter() {
  return new LoginLimiter({
    freeFailures: 5,
    baseDelayMs: 2_000,
    maxDelayMs: 15 * 60_000,
    maxAttemptsPerWindow: 100_000,
    windowMs: 60_000,
    forgetAfterMs: 24 * 60 * 60_000,
  });
}

function unauthorized(c: Context<AppEnv>) {
  return c.text("Unauthorized", 401, { "WWW-Authenticate": REALM, "Cache-Control": "no-store" });
}

export function davRoutes(deps: DavProxyDeps) {
  const limiter = deps.limiter ?? davLimiter();
  const fetchFn = deps.fetchFn ?? ((i: string, init: RequestInit) => fetch(i, init));

  const handle = async (c: Context<AppEnv>) => {
    if (deps.radicaleUrl === null) return c.text("DAV is not configured", 503);
    const url = new URL(c.req.url);
    const path = upstreamPath(url.pathname);
    if (path === null) return c.text("Not Found", 404);

    const ip = c.var.req.ip;
    const keys = [`dav:ip:${ip ?? "unknown"}`];
    const decision = limiter.check(keys);
    if (!decision.allowed) {
      return c.text("Too Many Requests", 429, {
        "Retry-After": String(Math.ceil(decision.retryAfterMs / 1000)),
      });
    }
    const creds = parseBasicAuth(c.req.header("authorization"));
    if (creds === null) return unauthorized(c);
    const ok = creds.user === DAV_USERNAME && (await deps.passwords.verify(creds.pass)) !== null;
    if (!ok) {
      const count = limiter.fail(keys);
      deps.logger.warn({ ip, user: creds.user.slice(0, 64), count }, "dav auth failed");
      deps.onAuthFailure?.(ip, count);
      return unauthorized(c);
    }
    limiter.succeed(keys);

    const headers = new Headers();
    c.req.raw.headers.forEach((v, k) => {
      if (!DROP_REQUEST.has(k.toLowerCase())) headers.set(k, v);
    });
    headers.set("x-remote-user", DAV_USERNAME);
    headers.set("x-script-name", DAV_PREFIX);

    const method = c.req.method.toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD" && c.req.raw.body !== null;
    let upstream: Response;
    try {
      upstream = await fetchFn(`${deps.radicaleUrl.replace(/\/$/, "")}${path}${url.search}`, {
        method,
        headers,
        redirect: "manual",
        ...(hasBody ? { body: await c.req.arrayBuffer() } : {}),
      });
    } catch (err) {
      deps.logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        "radicale unreachable",
      );
      return c.text("DAV backend unavailable", 502);
    }
    const out = new Headers();
    upstream.headers.forEach((v, k) => {
      if (!DROP_RESPONSE.has(k.toLowerCase())) out.set(k, v);
    });
    out.set("Cache-Control", "no-store");
    const body =
      method === "HEAD" || upstream.status === 204 || upstream.status === 304
        ? null
        : upstream.body;
    return new Response(body, { status: upstream.status, headers: out });
  };

  return (
    new Hono<AppEnv>()
      // RFC 6764: 클라이언트가 서비스 주소를 찾는 경로
      .all("/.well-known/caldav", (c) => c.redirect(`${DAV_PREFIX}/`, 301))
      .all("/.well-known/carddav", (c) => c.redirect(`${DAV_PREFIX}/`, 301))
      .all(DAV_PREFIX, handle)
      .all(`${DAV_PREFIX}/*`, handle)
  );
}
