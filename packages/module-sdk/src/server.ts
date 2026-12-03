import type { ModuleDatabase } from "@desk/db/module-db";
import type { IndexSource } from "@desk/search";
import type {
  AccountCredentials,
  AccountInfo,
  AccountKind,
  AccountServiceName,
  ServerEndpoint,
} from "@desk/shared";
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

export interface EnqueueOptions {
  /** 이 시각 이후에 실행한다 */
  startAfter?: Date;
  /** 같은 키의 대기 중인 작업이 있으면 새로 넣지 않는다 */
  singletonKey?: string;
}

/** 모듈 작업 큐 (pg-boss). 이름 앞에 `<moduleId>.`가 자동으로 붙는다. */
export interface ModuleJobs {
  register: (name: string, handler: (data: unknown) => Promise<void>) => Promise<void>;
  enqueue: (name: string, data: Record<string, unknown>, opts?: EnqueueOptions) => Promise<void>;
  /** cron 일정으로 반복 실행한다 (API v3). 같은 이름으로 다시 부르면 일정을 바꾼다. */
  schedule: (name: string, cron: string, data?: Record<string, unknown>) => Promise<void>;
}

/** 계정 토큰을 쓸 수 없을 때 (재동의 필요, 연결 끊김). 계정 상태는 이미 `reauth`로 바뀌어 있다. */
export class AccountAuthError extends Error {
  override name = "AccountAuthError";
  readonly accountId: string;
  constructor(accountId: string, message: string) {
    super(message);
    this.accountId = accountId;
  }
}

/** 메일 서버 주소 (API v4, ADR 023). 운영 기본값은 실제 서비스이고 E2E에서만 목 서버로 바꾼다. */
export interface MailEndpoints {
  google: { imap: ServerEndpoint; smtp: ServerEndpoint };
  microsoft: { imap: ServerEndpoint; smtp: ServerEndpoint };
  /** Mailgun API 기본 주소 (지역별) */
  mailgunApi: { us: string; eu: string };
  mailgunSmtp: { us: ServerEndpoint; eu: ServerEndpoint };
}

export const DEFAULT_MAIL_ENDPOINTS: MailEndpoints = {
  google: {
    imap: { host: "imap.gmail.com", port: 993, security: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, security: "tls" },
  },
  microsoft: {
    imap: { host: "outlook.office365.com", port: 993, security: "tls" },
    smtp: { host: "smtp.office365.com", port: 587, security: "starttls" },
  },
  mailgunApi: { us: "https://api.mailgun.net", eu: "https://api.eu.mailgun.net" },
  mailgunSmtp: {
    us: { host: "smtp.mailgun.org", port: 587, security: "starttls" },
    eu: { host: "smtp.eu.mailgun.org", port: 587, security: "starttls" },
  },
};

/** OAuth 계정의 API 주소 (테스트에서 목 서버로 바꿀 수 있다) */
export interface AccountEndpoints {
  googleApi: string;
  googlePeopleApi: string;
  microsoftGraph: string;
  /** API v4 */
  mail: MailEndpoints;
}

/**
 * 연결된 계정 (SPEC 7.3, ADR 017). 토큰 저장/갱신/재동의 감지는 gateway가 하고, 모듈은 이것만 쓴다.
 * `getCredentials`는 자격증명 계정(IMAP/DAV/Mailgun)만 값을 돌려주고, 호출은 감사 로그에 남지 않는다
 * (동기화마다 불리므로). 값을 로그/응답에 넣지 않는다.
 */
export interface ModuleAccounts {
  list: (filter?: { kind?: AccountKind; service?: AccountServiceName }) => Promise<AccountInfo[]>;
  get: (id: string) => Promise<AccountInfo | null>;
  /** OAuth 접근 토큰. 만료가 가까우면 갱신한다. 갱신이 거절되면 AccountAuthError */
  getAccessToken: (id: string, opts?: { resource?: "graph" | "outlook" }) => Promise<string>;
  getCredentials: (id: string) => Promise<AccountCredentials | null>;
  /** API가 401/403으로 토큰을 거절했을 때 알린다. 계정을 `reauth`로 바꾸고 알림을 보낸다. */
  reportAuthFailure: (id: string, message: string) => Promise<void>;
  endpoints: () => AccountEndpoints;
}

/** 내부 Radicale(CalDAV/CardDAV) 접속 정보 (ADR 020). 설정되지 않았으면 null */
export interface LocalDav {
  /** 사용자 홈 컬렉션 URL (`http://radicale:5232/desk/`) */
  homeUrl: string;
  /** Radicale에 보낼 인증 헤더 (`X-Remote-User`) */
  headers: Record<string, string>;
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
  // ── API v3 (ADR 017) ──
  accounts: ModuleAccounts;
  /** 내부 Radicale. compose에 radicale이 없으면 null */
  localDav: LocalDav | null;
  /** 실효 공개 주소 (`https://desk.example.com`). 없으면 null */
  publicOrigin: () => Promise<string | null>;
  /** 소유자 시간대 (IANA, 예: `Asia/Seoul`) */
  timezone: () => Promise<string>;
  // ── API v4 (ADR 023) ──
  /**
   * 모듈 자기 테이블(`<moduleId>_*`, `@desk/db/<moduleId>`)용 DB 핸들. 코어 테이블은 만지지 않는다
   * (modules/**에서 `@desk/db`, `@desk/db/schema` import는 lint가 막는다).
   */
  db: ModuleDatabase;
  // ── API v5 (ADR 027) ──
  /** 검색 인덱스 변경 알림 */
  search: ModuleSearch;
}

export interface SearchResult {
  id: string;
  title: string;
  snippet?: string;
  link: string;
  score?: number;
  /** 미리보기 패널에 보여줄 값 (API v5) */
  meta?: Record<string, unknown>;
}

/** 커넥터가 만드는 검색 문서 (API v5, ADR 027). `id`/`source`는 gateway가 붙인다 */
export interface IndexDocInput {
  externalId: string;
  /** 앱 딥링크 (`/app/<appId>?...`) */
  uri: string;
  title: string;
  body: string;
  /** ISO 8601 */
  updatedAt: string;
  meta?: Record<string, unknown>;
}

/**
 * 검색 인덱스 커넥터 (API v5, ADR 027). 모듈은 변경을 `ctx.search.changed`로 알리고, gateway 인덱서(작업 큐)가
 * `load`로 문서를 만들어 Meilisearch에 넣는다. `scan`은 전체 재인덱싱과 정리(지워진 문서 찾기)에 쓴다.
 */
export interface SearchConnectorDef {
  source: IndexSource;
  /** 모든 externalId를 배치로 돌려준다 */
  scan: () => AsyncIterable<string[]>;
  /** 문서를 만든다. 없어진 ID는 결과에서 빼면 인덱스에서 지운다 */
  load: (externalIds: string[]) => Promise<IndexDocInput[]>;
}

export interface SearchSourceDef {
  /** 통합 검색 결과의 소스 이름 (SSE `source`) */
  id: string;
  name: string;
  /** 검색 인덱스 커넥터 (API v5). 있으면 인덱스에서 찾는다 */
  connector?: SearchConnectorDef;
  /** 모듈이 직접 찾는다. 커넥터가 없거나 검색 엔진을 쓸 수 없을 때 쓴다 */
  search?: (query: string, opts: { limit: number; signal: AbortSignal }) => Promise<SearchResult[]>;
}

/** 검색 인덱스에 변경을 알린다 (API v5). 실제 색인은 작업 큐에서 하므로 바로 돌아온다 */
export interface ModuleSearch {
  /** 이 문서들이 생기거나 바뀌거나 없어졌다 */
  changed: (source: IndexSource, externalIds: string[]) => Promise<void>;
  /** externalId가 이 접두사로 시작하는 문서를 모두 지운다 (폴더 삭제 등) */
  removePrefix: (source: IndexSource, prefix: string) => Promise<void>;
  /** 소스 전체를 다시 훑어 바뀐 것만 반영한다 (scan + load + 해시 비교) */
  resync: (source: IndexSource) => Promise<void>;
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
