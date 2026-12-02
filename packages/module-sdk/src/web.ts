import { apiErrorSchema, type ErrorCode } from "@desk/shared";
import { createContext, useContext, type ComponentType } from "react";
import type { z } from "zod";
import { validateManifest, type ModuleManifest, type NotificationSeverity } from "./index.ts";

// 웹 전용 모듈 정의 (ADR 006). 셸이 앱 런처와 창에서 사용한다.

export interface AppProps {
  windowId: string;
  params: Record<string, string>;
}

export interface WebModule<M extends ModuleManifest = ModuleManifest> {
  manifest: M;
  /** 창을 열 때 처음 로드한다 (React.lazy) */
  entry?: () => Promise<{ default: ComponentType<AppProps> }>;
}

export function defineWebModule<const M extends ModuleManifest>(mod: WebModule<M>): WebModule<M> {
  validateManifest(mod.manifest);
  return mod;
}

export type ThemePreference = "system" | "light" | "dark";

/** 이 브라우저의 Push 지원/구독 상태 (T1.60) */
export interface PushState {
  supported: boolean;
  /** 지원하지 않거나 막힌 이유 (안내 문구) */
  reason: string | null;
  permission: "default" | "granted" | "denied" | "unsupported";
  subscribed: boolean;
  secureContext: boolean;
  ios: boolean;
  /** 홈 화면에 설치한 PWA로 실행 중인가 */
  standalone: boolean;
}

/** 셸이 앱에 주는 기능 */
export interface HostApi {
  deviceId: string;
  /** 재인증(step-up) 다이얼로그를 띄운다. 성공하면 true */
  requestReauth: () => Promise<boolean>;
  toast: (t: { title: string; body?: string; severity?: NotificationSeverity }) => void;
  openApp: (appId: string, params?: Record<string, string>) => void;
  setWindowTitle: (windowId: string, title: string) => void;
  theme: { get: () => ThemePreference; set: (t: ThemePreference) => void };
  push: {
    state: () => Promise<PushState>;
    enable: (deviceLabel?: string) => Promise<void>;
    disable: () => Promise<void>;
    /** Service Worker가 이 기기에 띄운 알림 목록 (수신 확인용) */
    shown: () => Promise<Array<{ title: string; body: string; tag: string }>>;
  };
  /** 패스키 등록 (필요하면 재인증을 거친다) */
  registerPasskey: (name?: string) => Promise<void>;
  /** 재인증이 필요하면 다이얼로그를 띄운 뒤 다시 시도한다 */
  withReauth: <T>(fn: () => Promise<T>) => Promise<T>;
}

export const HostContext = createContext<HostApi | null>(null);

export function useHost(): HostApi {
  const host = useContext(HostContext);
  if (host === null) throw new Error("HostContext가 없습니다 (셸 밖에서 렌더링됨)");
  return host;
}

export class ApiRequestError extends Error {
  override name = "ApiRequestError";
  readonly status: number;
  readonly code: ErrorCode | "NETWORK";

  constructor(status: number, code: ErrorCode | "NETWORK", message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * gateway API 호출. 에러 응답(`{ error: { code, message } }`)은 ApiRequestError로 던진다.
 * schema를 주면 응답을 검증해 돌려주고, 없으면 본문을 버린다.
 */
export function apiRequest<T>(
  path: string,
  options: ApiRequestOptions & { schema: z.ZodType<T> },
): Promise<T>;
export function apiRequest(path: string, options?: ApiRequestOptions): Promise<void>;
export async function apiRequest(
  path: string,
  options: ApiRequestOptions & { schema?: z.ZodType } = {},
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      headers: {
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch {
    throw new ApiRequestError(0, "NETWORK", "서버에 연결할 수 없습니다");
  }
  const text = await res.text();
  const json: unknown = text === "" ? undefined : safeJson(text);
  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(json);
    if (parsed.success) {
      throw new ApiRequestError(res.status, parsed.data.error.code, parsed.data.error.message);
    }
    throw new ApiRequestError(res.status, "INTERNAL", `요청 실패 (${res.status})`);
  }
  return options.schema === undefined ? undefined : options.schema.parse(json);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
