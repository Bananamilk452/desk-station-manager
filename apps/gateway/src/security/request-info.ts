import type { Context } from "hono";
import type { RequestInfo } from "../context.ts";
import { resolveClientIp } from "./ip.ts";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLocalhostOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

interface SocketInfo {
  remoteAddress?: string;
  encrypted?: boolean;
}

/** @hono/node-server가 c.env.incoming에 넣어 주는 Node 소켓 정보 */
function nodeSocket(c: Context): SocketInfo | undefined {
  const env: unknown = c.env;
  if (env !== null && typeof env === "object" && "incoming" in env) {
    const incoming: unknown = env.incoming;
    if (incoming !== null && typeof incoming === "object" && "socket" in incoming) {
      const socket: unknown = incoming.socket;
      if (socket !== null && typeof socket === "object") return socket;
    }
  }
  return undefined;
}

export interface RequestInfoOptions {
  trustProxy: boolean;
  /** 테스트에서 소켓 IP 대신 쓴다 */
  fallbackIp?: string;
}

export function resolveRequestInfo(c: Context, opts: RequestInfoOptions): RequestInfo {
  const socket = nodeSocket(c);
  const url = new URL(c.req.url);
  const forwardedProto = opts.trustProxy
    ? c.req.header("x-forwarded-proto")?.split(",")[0]?.trim()
    : undefined;
  const https =
    socket?.encrypted === true || url.protocol === "https:" || forwardedProto === "https";
  const forwardedHost = opts.trustProxy
    ? c.req.header("x-forwarded-host")?.split(",")[0]?.trim()
    : undefined;
  const host = forwardedHost ?? c.req.header("host") ?? url.host;
  const selfOrigin = `${https ? "https" : "http"}://${host}`;
  const ip = resolveClientIp(
    socket?.remoteAddress ?? opts.fallbackIp,
    c.req.header("x-forwarded-for"),
    opts.trustProxy,
  );
  return {
    ip,
    userAgent: c.req.header("user-agent")?.slice(0, 512) ?? null,
    https,
    secureContext: https || isLocalhostOrigin(selfOrigin),
    selfOrigin,
  };
}
