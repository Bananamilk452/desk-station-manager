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
}

export function defineServerModule<const M extends ModuleManifest>(
  mod: ServerModule<M>,
): ServerModule<M> {
  validateManifest(mod.manifest);
  return mod;
}
