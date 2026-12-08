import { apiErrorSchema, type ErrorCode, type SpotlightHotkey } from "@desk/shared";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type RefObject,
} from "react";
import type { z } from "zod";
import { validateManifest, type ModuleManifest, type NotificationSeverity } from "./index.ts";

// 웹 전용 모듈 정의 (ADR 006). 셸이 앱 런처와 창에서 사용한다.

export interface AppProps {
  windowId: string;
  params: Record<string, string>;
}

/** 대시보드 위젯 컴포넌트가 받는 값 (API v9, ADR 049) */
export interface WidgetProps {
  widgetId: string;
  /** "내용 가리기": 제목/본문 같은 내용 대신 개수만 보여 준다 */
  hidden: boolean;
  /** 화면에 보이는 동안만 true. false면 새로고침(폴링)을 멈춘다 */
  visible: boolean;
  /** 매니페스트 refreshSec (ms) */
  refreshMs: number;
  /** 딥링크 열기 (`/app/<appId>?...`) */
  openLink: (link: string) => void;
}

/** `/share` 화면에 보여 줄 공유 내용 요약 (API v10). 파일 내용은 넘기지 않는다 */
export interface SharePayloadSummary {
  title: string | null;
  text: string | null;
  url: string | null;
  files: Array<{ name: string; type: string; size: number }>;
}

/**
 * 공유 타깃 저장 옵션 편집기 (API v10, ADR 052). `/share` 화면이 저장 위치 아래에 그린다.
 * 값은 서버 `shareHandlers`의 `options` 스키마로 다시 검증된다.
 */
export interface ShareOptionsProps {
  targetId: string;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  payload: SharePayloadSummary;
}

export interface WebModule<M extends ModuleManifest = ModuleManifest> {
  manifest: M;
  /** 창을 열 때 처음 로드한다 (React.lazy) */
  entry?: () => Promise<{ default: ComponentType<AppProps> }>;
  /** 매니페스트 `widgets`의 id → lazy 컴포넌트 (API v9) */
  widgets?: Record<string, () => Promise<{ default: ComponentType<WidgetProps> }>>;
  /** 매니페스트 `shareTargets`의 id → 저장 옵션 편집기 (API v10). 없으면 옵션 없이 저장한다 */
  shareOptions?: Record<string, () => Promise<{ default: ComponentType<ShareOptionsProps> }>>;
}

export function defineWebModule<const M extends ModuleManifest>(mod: WebModule<M>): WebModule<M> {
  validateManifest(mod.manifest);
  const declared = new Set((mod.manifest.widgets ?? []).map((w) => w.id));
  for (const id of Object.keys(mod.widgets ?? {})) {
    if (!declared.has(id))
      throw new Error(`모듈 '${mod.manifest.id}': 위젯 '${id}'가 매니페스트에 없습니다`);
  }
  const targets = new Set((mod.manifest.shareTargets ?? []).map((t) => t.id));
  for (const id of Object.keys(mod.shareOptions ?? {})) {
    if (!targets.has(id))
      throw new Error(`모듈 '${mod.manifest.id}': 공유 타깃 '${id}'가 매니페스트에 없습니다`);
  }
  return mod;
}

/** 셸 종류 (API v10). 같은 앱 컴포넌트가 데스크톱 창 관리자와 모바일 셸 양쪽에서 돈다 */
export type ShellKind = "desktop" | "mobile";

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

/** PWA 설치/업데이트 상태 (T9.1, ADR 042) */
export interface PwaState {
  secureContext: boolean;
  ios: boolean;
  /** 설치한 앱(standalone)으로 실행 중인가 */
  standalone: boolean;
  /** 브라우저 설치 프롬프트를 띄울 수 있는가 (Chrome/Edge의 beforeinstallprompt) */
  canInstall: boolean;
  /** 이 브라우저에서 설치를 마쳤다 (appinstalled) */
  installed: boolean;
  /** Service Worker가 이 페이지를 제어하고 앱 셸을 캐시해 두었다 (오프라인으로 열 수 있음) */
  offlineReady: boolean;
  /** 새 버전 Service Worker가 설치되어 기다리는 중 */
  updateReady: boolean;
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
  // ── API v2 (ADR 012) ──
  /** 서버 모듈이 `ctx.publish(type, data)`로 보낸 SSE 이벤트를 받는다. 해제 함수를 돌려준다. */
  events: {
    subscribe: (moduleId: string, type: string, fn: (data: unknown) => void) => () => void;
  };
  /** 파일 경로를 열 수 있는 앱 ID (매니페스트 `app.opens`). 없으면 null */
  appForFile: (path: string) => string | null;
  // ── API v5 (ADR 028) ──
  /** 스포트라이트 (셸). 단축키는 이 기기에 저장된다 */
  spotlight: {
    open: (query?: string) => void;
    hotkeys: () => SpotlightHotkey[];
    setHotkeys: (keys: SpotlightHotkey[]) => void;
  };
  // ── PWA (ADR 042) ──
  pwa: {
    /** 바뀌기 전까지 같은 객체를 돌려준다 (useSyncExternalStore용) */
    state: () => PwaState;
    subscribe: (fn: () => void) => () => void;
    /** 브라우저 설치 프롬프트. 띄울 수 없으면 "unavailable" */
    install: () => Promise<"accepted" | "dismissed" | "unavailable">;
    /** 기다리는 새 버전으로 바꾸고 새로고침한다 */
    applyUpdate: () => void;
  };
  // ── API v10 (ADR 052) ──
  /** 지금 셸 (데스크톱 창 관리자 / 모바일 전체 화면) */
  shell: {
    kind: () => ShellKind;
    subscribe: (fn: () => void) => () => void;
    /** 셸 선택 (`auto`는 화면 폭/터치로). 이 기기에 저장된다 */
    mode: () => "auto" | ShellKind;
    setMode: (mode: "auto" | ShellKind) => void;
  };
  /**
   * 앱 안 화면 단계(목록 → 상세)를 브라우저 히스토리와 맞춘다. `push`는 단계를 하나 쌓고 해제 함수를 돌려준다.
   * 사용자가 뒤로 가기(안드로이드 제스처, iOS 스와이프, 브라우저 버튼)를 하면 `onBack`이 불린다.
   * 앱이 직접 단계를 닫을 때는 해제 함수를 부른다. 데스크톱 셸에서는 히스토리를 쓰지 않는다.
   */
  back: { push: (onBack: () => void) => () => void };
  /**
   * 당겨서 새로고침 (모바일 셸). 창마다 하나를 등록한다. 등록하지 않은 앱은 셸이 앱을 다시 마운트한다.
   */
  refresh: { register: (windowId: string, fn: () => Promise<unknown> | void) => () => void };
}

/** 지금 셸 종류 (API v10) */
export function useShellKind(): ShellKind {
  const host = useHost();
  return useSyncExternalStore(host.shell.subscribe, host.shell.kind, host.shell.kind);
}

/**
 * 앱 안 화면 단계 (API v10). `active`가 true인 동안 히스토리에 단계를 하나 쌓고, 뒤로 가기를 하면 `onBack`을 부른다.
 * 예: 목록에서 메일을 열면 `useBackStep(selected !== null, () => setSelected(null))`.
 */
export function useBackStep(active: boolean, onBack: () => void): void {
  const host = useContext(HostContext);
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!active || host === null) return undefined;
    return host.back.push(() => latest.current());
  }, [active, host]);
}

/** 당겨서 새로고침 처리기 (API v10). 모바일 셸이 아니면 불리지 않는다 */
export function useRefreshHandler(windowId: string, fn: () => Promise<unknown> | void): void {
  const host = useContext(HostContext);
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => {
    if (host === null) return undefined;
    return host.refresh.register(windowId, () => latest.current());
  }, [host, windowId]);
}

/** 좁은 레이아웃 기준 폭 (px). 앱 창(또는 모바일 화면)의 실제 폭으로 판단한다 */
export const NARROW_WIDTH = 640;

/**
 * 요소 폭이 기준보다 좁은가 (API v10). 모바일 셸뿐 아니라 데스크톱에서 창을 좁게 줄여도 같은 레이아웃이 된다.
 * 돌려준 콜백 ref를 앱의 바깥 요소에 붙인다.
 */
export function useNarrow(threshold = NARROW_WIDTH): [(el: HTMLElement | null) => void, boolean] {
  const [narrow, setNarrow] = useState(false);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      ro.current?.disconnect();
      ro.current = null;
      if (el === null || typeof ResizeObserver === "undefined") return;
      const measure = () => {
        const w = el.clientWidth;
        if (w > 0) setNarrow(w < threshold);
      };
      measure();
      const obs = new ResizeObserver(measure);
      obs.observe(el);
      ro.current = obs;
    },
    [threshold],
  );
  return [ref, narrow];
}

// ── 창 간 드래그 프로토콜 (T2.19, ADR 014) ─────────────────
// 앱 안의 드래그는 각 앱이 dnd-kit 등으로 처리한다. 포인터가 다른 창 위에서 놓이면 소스 앱이 `deskDragEnd`를
// 호출하고, `useDeskDropTarget`으로 등록한 대상이 받는다. 브라우저 기본 드래그(HTML5 DnD)는 OS 파일에만 쓴다.

export interface DeskDragItem {
  kind: "file";
  /** 파일 볼륨 기준 경로 (`/Docs/a.md`) */
  path: string;
  name: string;
  isDir: boolean;
  size?: number;
  mime?: string;
}

export interface DeskDragPayload {
  /** 드래그를 시작한 앱 ID */
  source: string;
  items: DeskDragItem[];
}

export interface DeskDropTarget {
  el: HTMLElement;
  accepts: (payload: DeskDragPayload) => boolean;
  onOver?: (over: boolean) => void;
  onDrop: (payload: DeskDragPayload) => void;
}

const dropTargets = new Set<DeskDropTarget>();
let hovered: DeskDropTarget | null = null;

export function registerDropTarget(target: DeskDropTarget): () => void {
  dropTargets.add(target);
  return () => {
    dropTargets.delete(target);
    if (hovered === target) hovered = null;
  };
}

function targetAt(x: number, y: number, payload: DeskDragPayload): DeskDropTarget | null {
  if (typeof document === "undefined") return null;
  for (const el of document.elementsFromPoint(x, y)) {
    for (const t of dropTargets) {
      if ((t.el === el || t.el.contains(el)) && t.accepts(payload)) return t;
    }
  }
  return null;
}

/** 드래그 중 포인터 이동. 대상 위에 있으면 true */
export function deskDragMove(x: number, y: number, payload: DeskDragPayload): boolean {
  const t = targetAt(x, y, payload);
  if (t !== hovered) {
    hovered?.onOver?.(false);
    t?.onOver?.(true);
    hovered = t;
  }
  return t !== null;
}

/** 드래그 끝. 대상이 받았으면 true */
export function deskDragEnd(x: number, y: number, payload: DeskDragPayload): boolean {
  hovered?.onOver?.(false);
  hovered = null;
  const t = targetAt(x, y, payload);
  if (t === null) return false;
  t.onDrop(payload);
  return true;
}

export function useDeskDropTarget(
  ref: RefObject<HTMLElement | null>,
  opts: {
    accepts?: (payload: DeskDragPayload) => boolean;
    onDrop: (payload: DeskDragPayload) => void;
  },
): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });
  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    return registerDropTarget({
      el,
      accepts: (p) => latest.current.accepts?.(p) ?? true,
      onOver: setOver,
      onDrop: (p) => latest.current.onDrop(p),
    });
  }, [ref]);
  return over;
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
