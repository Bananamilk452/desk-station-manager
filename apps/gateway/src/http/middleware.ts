import { AppError, ErrorCode } from "@desk/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { securityHeaders } from "../security/headers.ts";
import { isOriginAllowed } from "../security/origin.ts";
import { resolveRequestInfo } from "../security/request-info.ts";

/** 연결 정보 계산 + 보안 헤더 (T1.26) */
export function requestContext(opts: {
  trustProxy: boolean;
  fallbackIp?: string | undefined;
}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const req = resolveRequestInfo(c, {
      trustProxy: opts.trustProxy,
      ...(opts.fallbackIp === undefined ? {} : { fallbackIp: opts.fallbackIp }),
    });
    c.set("req", req);
    c.set("session", null);
    await next();
    for (const [k, v] of Object.entries(securityHeaders({ https: req.https }))) {
      if (!c.res.headers.has(k)) c.res.headers.set(k, v);
    }
    // 모듈이 직접 정한 값(썸네일의 private 캐시 등)은 그대로 둔다.
    if (c.req.path.startsWith("/api/") && !c.res.headers.has("Cache-Control"))
      c.res.headers.set("Cache-Control", "no-store");
  };
}

/** 공개 공유 경로 (T11.15). 인증 밖이고 허용 대역도 따로 쓴다 */
export function isSharePath(path: string): boolean {
  return path === "/s" || path.startsWith("/s/");
}

/** 빠른 메모 공개 경로 (T13.13) */
export function isCapturePath(path: string): boolean {
  return path === "/api/capture" || path === "/api/capture/";
}

/**
 * IP allowlist (T1.27). 웹 셸 정적 파일까지 포함해 모든 요청에 적용한다.
 * 공유 경로(`/s/*`)는 공유 전용 허용 대역을 쓴다 (T11.18, Q7: 기본은 인터넷).
 * 빠른 메모(`/api/capture`)는 빠른 메모 전용 허용 대역을 쓴다 (T13.13, 기본은 사설망).
 */
export function ipAllowlist(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const ip = c.var.req.ip;
    const path = c.req.path;
    const list = isSharePath(path)
      ? core.share.allowlist()
      : isCapturePath(path)
        ? core.capture.allowlist()
        : core.allowlist();
    if (!list.allows(ip)) {
      core.logger.warn({ ip, path: c.req.path }, "blocked by ip allowlist");
      throw new AppError(ErrorCode.Forbidden, "허용되지 않은 네트워크에서의 접속입니다");
    }
    await next();
  };
}

const MAINTENANCE_OPEN = new Set([
  "/api/health",
  "/api/system/status",
  "/api/backup/restore/status",
  "/api/setup/restore/status",
]);

/**
 * 유지보수 모드 (T14.8, ADR 054). 전체 복원 중에는 API/DAV/공유/웹훅/빠른 메모를 모두 503으로 막는다.
 * 웹 셸 정적 파일은 연다 (안내 화면을 그려야 한다).
 */
export function maintenanceGate(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (core.maintenance.state() === null) return next();
    const p = c.req.path;
    if (MAINTENANCE_OPEN.has(p)) return next();
    const blocked =
      p.startsWith("/api/") ||
      p === "/api" ||
      p.startsWith("/dav") ||
      p.startsWith("/.well-known/") ||
      isSharePath(p) ||
      p === "/share-target";
    if (!blocked) return next();
    c.header("Retry-After", "30");
    throw new AppError(ErrorCode.Maintenance, "복원 중입니다. 잠시 후 다시 시도하세요");
  };
}

/** 상태를 바꾸는 API 요청의 Origin 검증 (T1.26) */
export function originCheck(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const allowed = isOriginAllowed({
      method: c.req.method,
      origin: c.req.header("origin"),
      secFetchSite: c.req.header("sec-fetch-site"),
      selfOrigin: c.var.req.selfOrigin,
      allowedOrigins: [await core.publicOrigin()].filter((o): o is string => o !== null),
    });
    if (!allowed) throw new AppError(ErrorCode.Forbidden, "허용되지 않은 출처의 요청입니다");
    await next();
  };
}

const PUBLIC_API = new Set(["/api/health", "/api/system/status"]);
const LOGIN_PREFIX = "/api/auth/login/";

/**
 * 설치 상태 게이트 + 인증 (T1.7, T1.15, SPEC 5.1).
 * - 설치 전: /api/setup/*과 공개 경로만 열린다.
 * - 설치 후: /api/setup/*은 영구히 410. 나머지는 로그인 경로를 빼고 전부 세션이 필요하다.
 */
export function setupAndAuth(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    if (PUBLIC_API.has(path)) return next();

    const installed = await core.owner.isInstalled();
    const isSetup = path === "/api/setup" || path.startsWith("/api/setup/");
    if (!installed) {
      if (isSetup) return next();
      throw new AppError(ErrorCode.SetupRequired, "설치 마법사를 먼저 완료해야 합니다");
    }
    if (isSetup) throw new AppError(ErrorCode.SetupLocked, "설치가 완료되어 설정 API가 잠겼습니다");

    const session = await core.sessions.fromRequest(c);
    c.set("session", session);
    if (path.startsWith(LOGIN_PREFIX)) return next();
    if (session === null) throw new AppError(ErrorCode.Unauthorized, "로그인이 필요합니다");
    await next();
  };
}

export function requireSession(c: { var: AppEnv["Variables"] }) {
  const s = c.var.session;
  if (s === null) throw new AppError(ErrorCode.Unauthorized, "로그인이 필요합니다");
  return s;
}

/** 재인증(step-up) 필요 (T1.20). 최근 5분 안에 패스키/패스워드를 다시 확인한 세션만 통과 */
export function requireReauth(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const s = requireSession(c);
    if (!core.sessions.isReauthValid(s)) {
      throw new AppError(ErrorCode.ReauthRequired, "이 작업은 본인 확인이 다시 필요합니다");
    }
    await next();
  };
}
