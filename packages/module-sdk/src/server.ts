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
  type ResourceKind,
  type ResourceRef,
  type ToolPreview,
} from "./index.ts";

export type { ResourceKind, ResourceRef, ToolPreview };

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
  // ── API v6 (ADR 035) ──
  /** LLM 호출 (`packages/llm` 경유) */
  llm: ModuleLlm;
  /** 문서 실행기. compose에 docrunner가 없으면 null */
  docs: ModuleDocRunner | null;
  // ── API v7 (ADR 044) ──
  /** 다른 모듈의 항목을 확인하거나 읽는다 (링크 검증, AI 액션 입력) */
  resources: ModuleResources;
  /** AI 금지 폴더 판단 (SPEC 7.17). 에이전트 읽기 도구는 결과 대신 `aiBlockedResult()`를 돌려준다 */
  aiPolicy: ModuleAiPolicy;
  /**
   * 이 모듈 알림 카테고리(`<moduleId>.*`)의 알림 액션 버튼 처리기. 토스트/Push의 버튼을 누르면 불린다.
   * 같은 카테고리로 다시 부르면 바꾼다.
   */
  onNotificationAction: (category: string, handler: NotificationActionHandler) => void;
  // ── API v8 (ADR 047) ──
  /** 버전 히스토리 (SPEC 7.18). 저장소는 gateway 코어에 있고 모듈은 "언제"만 알린다 */
  versions: ModuleVersions;
  // ── API v9 (ADR 049) ──
  /** 자동화 트리거 이벤트 (SPEC 7.20) */
  automation: ModuleAutomation;
}

// ── 자동화 (API v9, ADR 049, 050) ──

/** 템플릿 변수 설명 (`trigger.<path>`). 규칙 편집기와 저장 시 검사에 쓴다 */
export interface AutomationVariable {
  /** `trigger.` 뒤의 경로 (예: `mail.subject`) */
  path: string;
  label: string;
}

/** 트리거 이벤트. `data`는 템플릿에서 `{{trigger.<path>}}`로 읽는다 */
export interface AutomationEvent {
  data: Record<string, unknown>;
  /** 이 이벤트의 항목 (AI 금지 판단, 화면 링크) */
  resource?: ResourceRef;
  /** 실행 기록에 남길 한 줄 요약 (외부 콘텐츠면 짧게) */
  summary?: string;
}

/**
 * 자동화 트리거 (API v9). 모듈이 선언하고 `ctx.automation.emit(id, event)`로 알린다.
 * 메서드 문법으로 둔 것은 설정 타입(`C`)이 다른 정의를 한 목록에 담기 위해서다.
 */
export interface AutomationTriggerDef<C extends z.ZodObject = z.ZodObject> {
  /** `<moduleId>.<name>` */
  id: string;
  name: string;
  description?: string;
  /** 규칙마다 고르는 조건 (계정, 폴더, 경로 등) */
  config: C;
  variables: AutomationVariable[];
  /** 메일/웹훅/파일처럼 외부에서 온 내용이면 true. 실행이 "외부 콘텐츠를 읽음"이 된다 */
  untrusted: boolean;
  /** 이 이벤트가 규칙 조건에 맞는가. 없으면 모두 맞는다 */
  matches?(config: z.infer<C>, event: AutomationEvent): boolean;
  /** 같은 키의 이벤트를 ms 동안 모아 마지막 것만 실행한다 */
  debounce?(config: z.infer<C>, event: AutomationEvent): { key: string; ms: number } | null;
  /** 드라이런용 최근 실제 이벤트 (최신 먼저) */
  samples?(config: z.infer<C>, opts: { limit: number }): Promise<AutomationEvent[]>;
}

/**
 * 자동화 동작 (API v9). 같은 모듈의 에이전트 도구를 가리키고, 입력 스키마/위험도/미리보기/실행을 그 도구에서
 * 가져온다 (SPEC 7.20 "동작의 위험도는 대응하는 에이전트 도구의 등급을 그대로 쓴다").
 */
export interface AutomationActionDef {
  /** `<moduleId>.<name>` */
  id: string;
  name: string;
  description?: string;
  /** 에이전트 도구 이름 */
  tool: string;
}

export interface ModuleAutomation {
  /** 트리거 이벤트를 알린다. 맞는 규칙 찾기와 실행은 작업 큐에서 하므로 바로 돌아온다 */
  emit: (triggerId: string, event: AutomationEvent) => void;
}

/** 자동화 정의 묶음 (`ServerModule.automation`) */
export interface ModuleAutomationDefs {
  triggers?: AutomationTriggerDef[];
  actions?: AutomationActionDef[];
}

/** 트리거 정의 (타입 추론용) */
export function defineTrigger<C extends z.ZodObject>(
  def: AutomationTriggerDef<C>,
): AutomationTriggerDef {
  return def;
}

// ── 공유 타깃 (API v10, ADR 052, 053) ──

/** 공유로 받은 파일. 크기/형식은 gateway가 매니페스트 `accepts.files`로 이미 확인했다. 이름은 검증 전 값이다 */
export interface ShareFile {
  name: string;
  /** MIME 형식 (브라우저가 준 값, 믿지 않는다) */
  type: string;
  size: number;
  data: Uint8Array;
}

/**
 * 공유 내용. 폰의 다른 앱(또는 iOS 단축어)에서 온 외부 콘텐츠다. 에이전트에 넘길 때는 untrusted로 다룬다.
 * 매니페스트 `accepts`에 없는 형식은 gateway가 빼고 넘긴다.
 */
export interface ShareInput {
  title: string | null;
  text: string | null;
  url: string | null;
  files: ShareFile[];
}

export interface ShareResult {
  /** 저장 결과 한 줄 (예: "메모 '받은 메모'에 덧붙였습니다") */
  summary: string;
  /** 저장한 항목 딥링크 (`/app/<appId>?...`) */
  link?: string;
}

/**
 * 공유 타깃 저장 핸들러 (API v10). 매니페스트 `shareTargets`의 같은 ID와 짝을 이룬다.
 * `options`는 `/share` 화면에서 고른 값(저장 폴더, 덧붙일 메모 등)이고 저장 전에 이 스키마로 검증한다.
 * `via`가 `capture`면 iOS 단축어의 `/api/capture`에서 온 요청이다(세션 없음, 범위 `capture` 토큰).
 */
export interface ShareHandlerDef<O extends z.ZodObject = z.ZodObject> {
  /** `<moduleId>.<name>` (매니페스트 shareTargets에 있어야 한다) */
  id: string;
  options: O;
  save(
    input: ShareInput,
    options: z.infer<O>,
    ctx: { signal: AbortSignal; via: "share" | "capture" },
  ): Promise<ShareResult>;
}

/** 공유 핸들러 정의 (타입 추론용) */
export function defineShareHandler<O extends z.ZodObject>(
  def: ShareHandlerDef<O>,
): ShareHandlerDef {
  return def;
}

/** 모듈이 남길 수 있는 버전 출처 (API v8). 코어는 `restore`, `baseline`도 쓴다 */
export type ModuleVersionSource = "web" | "upload" | "agent" | "automation" | "external";

export interface VersionCaptureResult {
  captured: boolean;
  versionId?: string;
  /** 남기지 않은 이유 (꺼짐, 대상 아님, 같은 내용) */
  reason?: string;
}

export interface ModuleVersions {
  /**
   * 파일의 지금 내용을 버전으로 남긴다. `before`는 쓰기 직전, `after`는 쓴 뒤에 부른다. 내용은 gateway가 검증한
   * 경로에서 직접 읽는다. 마지막 버전과 같으면 남기지 않는다. `bundle`이면 묶음 간격 안의 같은 출처 버전을 바꾼다.
   * 대상이 아니면 `captured: false`, 디스크/DB 오류는 던진다.
   */
  capture: (
    path: string,
    opts: { source: ModuleVersionSource; phase: "before" | "after"; bundle?: boolean },
  ) => Promise<VersionCaptureResult>;
  /** gateway를 거친 이동/이름 변경. 폴더면 하위 히스토리도 함께 옮긴다 */
  moved: (from: string, to: string) => Promise<void>;
  /** 변경 감지 이벤트 (SMB 등 외부 변경). 경로별로 디바운스한 뒤 처리하므로 바로 돌아온다 */
  changed: (
    events: Array<{ path: string; event: "add" | "change" | "unlink" | "addDir" | "unlinkDir" }>,
  ) => void;
}

export interface NotificationActionHandler {
  (action: {
    notificationId: string;
    actionId: string;
    tag: string | null;
    link: string | null;
  }): Promise<void>;
}

/** AI 금지 판단 범위 (API v7). 메일은 계정 + 메일함 경로, 파일/메모는 파일 볼륨 가상 경로 */
export type AiScope =
  | { type: "mail"; accountId: string; folderPath: string; delimiter: string | null }
  | { type: "path"; path: string };

export interface ResourceInfo {
  ref: ResourceRef;
  title: string;
  /** 앱 딥링크 (`/app/<appId>?...`) */
  uri: string;
  /** AI 금지 판단 범위. 없으면 금지 대상이 아니다 (일정, 할 일) */
  scope?: AiScope;
}

/** AI 액션 입력용 본문. 메일은 정화한 텍스트다 */
export interface ResourceContent extends ResourceInfo {
  text: string;
  /** 쓰기 충돌 확인용 (메모) */
  etag?: string;
}

/**
 * 모듈이 자기 항목을 다른 모듈에 보여 주는 방법 (API v7). `describe`는 링크 검증에 쓰고 없으면 null,
 * `read`는 AI 액션처럼 서버가 내용을 직접 읽어야 할 때 쓴다. 둘 다 외부 식별자를 그대로 믿지 않고 검증한다.
 */
export interface ResourceProviderDef {
  kind: ResourceKind;
  describe: (id: string) => Promise<ResourceInfo | null>;
  read?: (id: string, opts: { signal?: AbortSignal }) => Promise<ResourceContent | null>;
}

/** 지워진 항목. 파일/메모 폴더는 접두사로 알린다 */
export type RemovedResource = ResourceRef | { kind: "file" | "note"; prefix: string };

export interface ModuleResources {
  describe: (ref: ResourceRef) => Promise<ResourceInfo | null>;
  read: (ref: ResourceRef, opts?: { signal?: AbortSignal }) => Promise<ResourceContent | null>;
  /** 항목이 지워졌다 (AI 액션 캐시 등 파생 데이터를 지운다). 실패해도 던지지 않는다 */
  removed: (items: RemovedResource[]) => Promise<void>;
}

export interface AiPolicyVerdict {
  allowed: boolean;
  /** 금지일 때 화면/에이전트에 보여 줄 이유 */
  reason?: string;
}

export interface ModuleAiPolicy {
  check: (target: ResourceRef | AiScope) => Promise<AiPolicyVerdict>;
}

/** 에이전트 읽기 도구가 AI 금지 항목 대신 돌려주는 값 (gateway가 `aiBlocked`를 보고 메모리 저장에서 뺀다) */
export function aiBlockedResult(
  label: string,
  reason?: string,
): {
  aiBlocked: true;
  item: string;
  message: string;
} {
  return {
    aiBlocked: true,
    item: label,
    message: reason ?? "AI 금지 항목입니다. 사용자가 이 폴더의 AI 처리를 막아 두었습니다.",
  };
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

/** 도구 실행 문맥 (API v6에서 runId/userInput 추가) */
export interface AgentToolContext {
  signal: AbortSignal;
  /** 에이전트 run ID (API v6). 감사 로그/작업 ID에 쓴다 */
  runId?: string;
  /**
   * 승인 카드에서 사용자가 직접 입력한 값 (API v6, `userFields`). 에이전트 입력으로 받지 않는 비밀번호 등이고
   * gateway는 저장하거나 로그에 남기지 않는다.
   */
  userInput?: Record<string, string>;
  /**
   * 누가 부르는가 (API v9). 자동화 동작/자동화 안의 에이전트면 `automation`이다. 버전 출처 등에 쓴다.
   * 없으면 `agent`.
   */
  actor?: "agent" | "automation";
  /** 드라이런 (API v9). read 도구만 이 값으로 불린다 */
  dryRun?: boolean;
}

export interface AgentToolDef<I extends z.ZodType = z.ZodType> {
  /** `^[a-z][a-z0-9_]{1,63}$`. 모듈 사이에 겹치면 gateway가 시작을 거부한다 */
  name: string;
  description: string;
  risk: AgentToolRisk;
  input: I;
  execute: (input: z.infer<I>, ctx: AgentToolContext) => Promise<unknown>;
  // ── API v6 (ADR 029, 035) ──
  /** `write` 이상 도구의 승인 카드 내용. 없으면 gateway가 입력 JSON을 보여 준다 */
  preview?: (input: z.infer<I>, ctx: { signal: AbortSignal }) => Promise<ToolPreview>;
  /** 결과에 외부 콘텐츠(메일 본문, 파일 내용 등)가 있다. 결과를 `<untrusted_content>`로 감싸고 run을 오염 표시한다 */
  untrusted?: boolean;
  /** 입력에 따라 위험도를 올린다 (덮어쓰기 → destructive). `risk`보다 낮은 값은 무시한다 */
  riskFor?: (input: z.infer<I>) => AgentToolRisk | Promise<AgentToolRisk>;
  /** 승인 카드에서 사용자에게 직접 받을 값 (예: PDF 비밀번호). 값은 `ctx.userInput`으로 들어온다 */
  userFields?: Array<{ name: string; label: string; secret?: boolean }>;
}

/** 모듈이 쓰는 LLM 호출 (API v6). 모델은 용도별 기본 모델이고 사용량/예산은 gateway가 처리한다 */
export interface ModuleLlm {
  /** 용도에 맞는 모델이 설정되어 있는가 */
  available: (purpose?: string) => Promise<boolean>;
  generateText: (req: {
    purpose?: string;
    system?: string;
    prompt: string;
    maxOutputTokens?: number;
    signal?: AbortSignal;
  }) => Promise<{ text: string }>;
}

/** docrunner 결과 파일 (scratch 볼륨 안의 절대 경로) */
export interface DocRunnerOutput {
  name: string;
  size: number;
  path: string;
}

export interface DocRunnerResult {
  ok: boolean;
  /** stdout이 JSON이면 파싱한 값 */
  json?: unknown;
  stdout: string;
  stderr: string;
  outputs: DocRunnerOutput[];
  error?: { code: string; message: string };
}

/**
 * 문서 실행기 (API v6, ADR 033). 입력 경로는 파일 볼륨 기준 상대 경로(검증 후)만 넘긴다.
 * 결과 파일은 scratch에 생기고, 파일 볼륨에 반영하는 것은 모듈이 한다. 끝나면 `cleanup(jobId)`.
 */
export interface ModuleDocRunner {
  run: (
    tool: string,
    args: Record<string, unknown>,
    opts: { jobId: string; signal?: AbortSignal },
  ) => Promise<DocRunnerResult>;
  cleanup: (jobId: string) => Promise<void>;
  health: () => Promise<boolean>;
}

/** fetch 핸들러. Hono 앱의 `fetch`를 그대로 넘기면 된다. 경로 접두사(`/api/m/<id>`)는 제거된 상태로 들어온다. */
export type ModuleFetch = (request: Request) => Response | Promise<Response>;

export interface ServerModule<M extends ModuleManifest = ModuleManifest> {
  manifest: M;
  /** `/api/m/<moduleId>/*`에 마운트된다. 인증 미들웨어는 gateway가 먼저 적용한다. */
  routes?: (ctx: ModuleContext) => ModuleFetch;
  searchSources?: (ctx: ModuleContext) => SearchSourceDef[];
  agentTools?: (ctx: ModuleContext) => AgentToolDef[];
  /** 다른 모듈에 보여 줄 항목 종류 (API v7, ADR 044). 종류마다 한 모듈만 */
  resources?: (ctx: ModuleContext) => ResourceProviderDef[];
  /** 자동화 트리거/동작 (API v9, ADR 049) */
  automation?: (ctx: ModuleContext) => ModuleAutomationDefs;
  /** 공유 타깃 저장 핸들러 (API v10, ADR 052). 매니페스트 `shareTargets`와 ID가 짝을 이룬다 */
  shareHandlers?: (ctx: ModuleContext) => ShareHandlerDef[];
  /** 모듈이 함께 배포하는 에이전트 스킬 디렉터리 (API v6, ADR 030). `<dir>/<name>/SKILL.md` */
  agentSkills?: { dir: string };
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
