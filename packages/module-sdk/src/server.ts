import type { z } from "zod";
import {
  validateManifest,
  type AgentToolRisk,
  type HealthStatus,
  type ModuleManifest,
  type NotifyInput,
} from "./index.ts";

// 서버 전용 모듈 정의 (ADR 006). gateway가 시작할 때 로드한다.

export interface ModuleLogger {
  debug: (obj: object, msg?: string) => void;
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
}

/** 모듈 전용 키-값 저장소 (Postgres `module_kv`). 값은 JSON으로 저장한다. */
export interface ModuleKv {
  /** 저장된 값을 schema로 검증해 돌려준다. 없거나 형식이 틀리면 null */
  get: <T>(key: string, schema: z.ZodType<T>) => Promise<T | null>;
  set: (key: string, value: unknown) => Promise<void>;
  delete: (key: string) => Promise<void>;
}

/** 모듈 작업 큐 (pg-boss). 이름 앞에 `<moduleId>.`가 자동으로 붙는다. */
export interface ModuleJobs {
  register: (name: string, handler: (data: unknown) => Promise<void>) => Promise<void>;
  enqueue: (name: string, data: Record<string, unknown>) => Promise<void>;
}

/** gateway가 모듈 요청에 붙이는 내부 헤더. 클라이언트가 보낸 같은 이름의 헤더는 gateway가 지운다. */
export const REAUTH_HEADER = "x-desk-reauth";

/** gateway가 모듈에 주는 기능. 모듈은 DB나 시크릿에 직접 접근하지 않고 이것을 쓴다. */
export interface ModuleContext {
  moduleId: string;
  logger: ModuleLogger;
  notify: (input: NotifyInput) => Promise<void>;
  /** 이 모듈의 system 범위 설정 (시크릿 필드 제외) */
  getSettings: () => Promise<Record<string, unknown>>;
  /** settings.secrets에 선언한 필드의 복호화된 값 */
  getSecret: (field: string) => Promise<string | null>;
  audit: (entry: {
    action: string;
    target?: string;
    success?: boolean;
    meta?: Record<string, unknown>;
  }) => Promise<void>;
  // ── API v2 (ADR 012) ──
  /** 데이터 디렉터리. `data`는 사용자 데이터 볼륨(`/data`), `cache`는 지워도 되는 캐시(`/cache`) */
  paths: { data: string; cache: string };
  kv: ModuleKv;
  jobs: ModuleJobs;
  /** 로그인된 브라우저에 SSE 이벤트를 보낸다. 웹은 `host.events.subscribe(moduleId, type, fn)`로 받는다. */
  publish: (type: string, data: unknown) => void;
  /** 이 요청의 세션이 최근 재인증(step-up)했는가. gateway가 붙인 내부 헤더로 판단한다. */
  isReauthed: (request: Request) => boolean;
}

export interface SearchResult {
  id: string;
  title: string;
  snippet?: string;
  link: string;
  score?: number;
}

export interface SearchSourceDef {
  id: string;
  name: string;
  search: (query: string, opts: { limit: number; signal: AbortSignal }) => Promise<SearchResult[]>;
}

export interface AgentToolDef<I extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  risk: AgentToolRisk;
  input: I;
  execute: (input: z.infer<I>, ctx: { signal: AbortSignal }) => Promise<unknown>;
}

/** fetch 핸들러. Hono 앱의 `fetch`를 그대로 넘기면 된다. 경로 접두사(`/api/m/<id>`)는 제거된 상태로 들어온다. */
export type ModuleFetch = (request: Request) => Response | Promise<Response>;

export interface ServerModule<M extends ModuleManifest = ModuleManifest> {
  manifest: M;
  /** `/api/m/<moduleId>/*`에 마운트된다. 인증 미들웨어는 gateway가 먼저 적용한다. */
  routes?: (ctx: ModuleContext) => ModuleFetch;
  searchSources?: (ctx: ModuleContext) => SearchSourceDef[];
  agentTools?: (ctx: ModuleContext) => AgentToolDef[];
  health?: (ctx: ModuleContext) => Promise<HealthStatus>;
  /** system 범위 설정이 저장된 뒤 호출된다 (SPEC 5.3) */
  onSettingsChange?: (value: Record<string, unknown>, ctx: ModuleContext) => Promise<void>;
  /** gateway 시작 시 1회 */
  init?: (ctx: ModuleContext) => Promise<void>;
  /** gateway 종료 시 1회 (감시자, 타이머 정리). API v2 */
  stop?: (ctx: ModuleContext) => Promise<void>;
}

export function defineServerModule<const M extends ModuleManifest>(
  mod: ServerModule<M>,
): ServerModule<M> {
  validateManifest(mod.manifest);
  return mod;
}
