import type { schema } from "@desk/db";

export type SessionRow = typeof schema.sessions.$inferSelect;

/** 요청마다 계산하는 연결 정보 */
export interface RequestInfo {
  ip: string | null;
  userAgent: string | null;
  /** 실제 HTTPS 연결 (TLS 또는 신뢰하는 프록시의 X-Forwarded-Proto) */
  https: boolean;
  /** HTTPS 또는 localhost: 패스키, Service Worker, Push 사용 가능 */
  secureContext: boolean;
  /** scheme://Host */
  selfOrigin: string;
}

export interface AppEnv {
  Variables: {
    req: RequestInfo;
    session: SessionRow | null;
  };
}
