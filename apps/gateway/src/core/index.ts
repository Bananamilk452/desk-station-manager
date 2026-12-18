import { schema, type Database } from "@desk/db";
import type { OAuthEndpoints } from "../accounts/oauth.ts";
import { createAccountService, type AccountService } from "../accounts/service.ts";
import {
  createDavPasswordService,
  DAV_USERNAME,
  type DavPasswordService,
} from "../dav/passwords.ts";
import type { ServerModule } from "@desk/module-sdk/server";
import { LoginLimiter } from "../auth/rate-limit.ts";
import { createSessionService, type SessionService } from "../auth/sessions.ts";
import { createSetupTokenManager, type SetupTokenManager } from "../auth/setup-token.ts";
import { ChallengeStore, simpleWebAuthn, type WebAuthnAdapter } from "../auth/webauthn.ts";
import type { JobRunner } from "../jobs/queue.ts";
import type { Logger } from "../logger.ts";
import { CORE_MODULES } from "../modules/core-modules.ts";
import { loadModules, type ModuleRegistry } from "../modules/registry.ts";
import { NotificationBus } from "../notifications/bus.ts";
import {
  createNotificationService,
  createWebPushSender,
  DELIVER_JOB,
  type NotificationService,
  type PushSender,
} from "../notifications/service.ts";
import { createAllowlist, DEFAULT_ALLOWLIST, type IpAllowlist } from "../security/ip.ts";
import { createAuditService, type AuditService } from "./audit.ts";
import type { SecretBox } from "./crypto/secretbox.ts";
import type { MasterKeySource } from "./crypto/master-key.ts";
import { createOwnerService, type OwnerService } from "./owner.ts";
import {
  createSecretStore,
  ensureSystemKeys,
  type SecretStore,
  type SystemKeys,
} from "./secrets.ts";
import { createSettingsService, type SettingsService } from "./settings.ts";
import { z } from "zod";
import type { SearchEngine } from "@desk/search";
import { MeiliEngine } from "@desk/search/meili";
import { ensureMeiliKey, MEILI_KEY_NAME } from "../search/key.ts";
import { createSearchService, REINDEX_JOB, type SearchService } from "../search/service.ts";
import { chmod, chown, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateText } from "@desk/llm";
import { HindsightClient } from "@desk/memory";
import { BUNDLED_SKILLS_DIR } from "@desk/module-agent/server";
import type { ModuleDocRunner, ModuleLlm, ModuleResources } from "@desk/module-sdk/server";
import {
  AI_ACTIONS_MODULE_ID,
  AI_CACHE_SWEEP_JOB,
  aiActionSettingsSchema,
  createAiActionService,
  type AiActionService,
} from "../ai/actions.ts";
import { createAiPolicyService, type AiPolicyService } from "../ai/policy.ts";
import { createResourceService } from "../ai/resources.ts";
import { LLM_PURPOSE_IDS, type LlmPurposeId } from "@desk/shared";
import { searchTool, skillTools } from "../agent/core-tools.ts";
import { createMcpManager, type McpManager } from "../agent/mcp.ts";
import { automationTools, isAutomationAdminTool } from "../agent/automation-tools.ts";
import { mcpAdminTools } from "../agent/mcp-tools.ts";
import {
  exaBackend,
  searxngBackend,
  webSearchTool,
  type HttpFetch,
  type SearchBackend,
} from "../agent/web-search.ts";
import { webTools } from "../agent/web-tools.ts";
import { createFeedbackService, type FeedbackService } from "../agent/feedback.ts";
import { createMemoryService, type MemoryService } from "../agent/memory.ts";
import {
  AGENT_MODULE_ID,
  AGENT_RUN_JOB,
  agentSettingsSchema,
  createAgentService,
  type AgentService,
  type AgentSettings,
  type RunContext,
} from "../agent/service.ts";
import {
  AUTOMATION_EXPIRE_JOB,
  AUTOMATION_MODULE_ID,
  AUTOMATION_RUN_JOB,
  AUTOMATION_TICK_JOB,
  createAutomationService,
  type AutomationService,
} from "../automation/service.ts";
import { createDestinationService, type DestinationService } from "../automation/destinations.ts";
import { createPinnedPoster, type Poster } from "../automation/outbound.ts";
import {
  extractSkillDirectives,
  loadSkillCatalog,
  type Skill,
  type SkillCatalog,
  type SkillSource,
} from "../agent/skills.ts";
import { fromModuleTool, type AgentToolEntry } from "../agent/tools.ts";
import { createDocRunnerClient } from "../docs/client.ts";
import { createLlmService, type LlmService } from "../llm/service.ts";
import { ensureInternalToken } from "./internal-token.ts";
import {
  CAPTURE_MODULE_ID,
  createCaptureService,
  type CaptureService,
} from "../capture/service.ts";
import { agentShareHandler } from "../share-target/agent.ts";
import { createShareTargetService, type ShareTargetService } from "../share-target/service.ts";
import { randomBytes, randomUUID } from "node:crypto";
import type { SourceId } from "@desk/backup/contract";
import { createBackupClient, type BackupClient } from "../backup/client.ts";
import { createMaintenanceService, type MaintenanceService } from "../backup/maintenance.ts";
import { masterKeyFingerprint, readJournal } from "../backup/manifest.ts";
import { createRestoreService, type RestoreService } from "../backup/restore.ts";
import {
  BACKUP_CHECK_JOB,
  BACKUP_MODULE_ID,
  BACKUP_REQUEST_JOB,
  BACKUP_SWEEP_JOB,
  BACKUP_TICK_JOB,
  createBackupService,
  type BackupService,
} from "../backup/service.ts";
import {
  createUpdateService,
  DEFAULT_RELEASE_REPO,
  UPDATE_CHECK_JOB,
  type UpdateService,
} from "../upgrade/updates.ts";
import { APP_VERSION } from "../version.ts";
import type { HealthStatus } from "@desk/module-sdk";
import { terminalTools } from "../agent/terminal-tools.ts";
import { createDockerClient, type DockerClient } from "../monitor/docker.ts";
import { createMonitorService, type MonitorService } from "../monitor/service.ts";
import { createTerminalClient, type TerminalClient } from "../terminal/client.ts";
import { createWsMcpTransport } from "../terminal/mcp-transport.ts";
import { kdeconnectTools } from "../agent/kdeconnect-tools.ts";
import { createKdeconnectClient, type KdeconnectClient } from "../kdeconnect/client.ts";
import {
  createKdeconnectService,
  KDECONNECT_MODULE_ID,
  type KdeconnectService,
} from "../kdeconnect/service.ts";
import {
  createTerminalService,
  TERMINAL_MODULE_ID,
  type TerminalService,
} from "../terminal/service.ts";
import {
  createShareService,
  SHARE_MODULE_ID,
  SHARE_SWEEP_JOB,
  type ShareService,
} from "../share/service.ts";
import {
  createVersionService,
  VERSIONS_BASELINE_JOB,
  VERSIONS_MODULE_ID,
  VERSIONS_PRUNE_JOB,
  type VersionService,
} from "../versions/service.ts";

/** docrunner 컨테이너 사용자/그룹 (ADR 037). gateway는 compose group_add로 이 그룹에 들어 있다 */
const DOCRUNNER_GID = 10001;

/** 내가 소유한 파일/폴더의 그룹과 권한을 바꾼다. 안 되면(권한 없음, Windows 개발 환경) 경고만 남긴다 */
async function shareWithGroup(p: string, gid: number, mode: number, logger: Logger): Promise<void> {
  try {
    const s = await stat(p);
    if (typeof process.getuid === "function" && s.uid === process.getuid()) {
      if (s.gid !== gid) await chown(p, s.uid, gid);
      if ((s.mode & 0o7777) !== mode) await chmod(p, mode);
    }
  } catch (err) {
    logger.warn(
      { path: p, err: err instanceof Error ? err.message : String(err) },
      "cannot share path with docrunner group",
    );
  }
}

/** 번들/모듈 스킬은 기본 켜짐, 사용자 스킬은 기본 꺼짐 (ADR 030) */
export function skillEnabled(s: Skill, st: AgentSettings): boolean {
  return s.source.kind === "user" ? st.skillsOn.includes(s.name) : !st.skillsOff.includes(s.name);
}

function toPurpose(p: string | undefined): LlmPurposeId {
  return LLM_PURPOSE_IDS.find((x) => x === p) ?? "fast";
}

export const ACCOUNTS_CHECK_JOB = "accounts.check";

export interface CoreConfig {
  /** 환경변수 PUBLIC_ORIGIN (마법사에서 저장한 값이 우선) */
  envPublicOrigin: string | null;
  trustProxy: boolean;
  /** 환경변수 IP_ALLOWLIST. 있으면 설정 화면 값보다 우선한다 (잠김 복구용) */
  ipAllowlistOverride: string[] | null;
  configDir: string;
  /** 사용자 데이터 볼륨 루트 (`/data`). 파일 볼륨은 `<dataDir>/files` */
  dataDir: string;
  /** 지워도 되는 캐시 (썸네일 등) */
  cacheDir: string;
  presetSetupToken?: string | undefined;
  masterKey: { source: MasterKeySource; path: string | null };
  pushSubject?: string | undefined;
  /** OAuth/외부 API 주소 (테스트에서 목 서버로 바꾼다) */
  oauthEndpoints: OAuthEndpoints;
  /** 내부 Radicale 주소 (`http://radicale:5232`). 없으면 DAV 비활성 */
  radicaleUrl: string | null;
  /** 테스트에서 소켓이 없을 때 쓸 IP */
  fallbackIp?: string;
  /** 검색 엔진 (5단계, ADR 027). url이 없으면 인덱스 없이 모듈의 직접 검색만 쓴다 */
  search?: {
    meiliUrl: string | null;
    /** 환경변수 MEILI_MASTER_KEY (있으면 자동 생성 키 대신) */
    masterKey: string | null;
    /** Meilisearch 컨테이너와 공유하는 키 파일 */
    keyFile: string | null;
    /** 인덱스 이름 접두사 (테스트 격리) */
    indexPrefix?: string;
  };
  /** 장기 메모리 (6단계, ADR 036). url이 없으면 메모리 기능이 꺼진다 */
  memory?: { hindsightUrl: string | null; keysDir: string | null };
  /** 문서 실행기 (6단계, ADR 033) */
  docrunner?: { url: string | null; tokenFile: string | null; scratchDir: string };
  /** 에이전트 웹 검색 (ADR 061). searxngUrl이 없으면 searxng 백엔드를 쓸 수 없다 */
  webSearch?: { searxngUrl: string | null };
  /** E2E 전용: 허용할 내부 호스트명 (목 LLM/MCP 서버) */
  allowInternalHosts?: string[];
  /** 터미널 서비스 (7단계, ADR 038). url이 없으면 터미널/에이전트 터미널 도구/stdio MCP가 꺼진다 */
  terminal?: { url: string | null; tokenFile: string | null };
  /** monitor (7단계, ADR 039) */
  monitor?: { dockerProxyUrl: string | null; project: string };
  /** 폰 연결 (8단계, ADR 040). url이 없으면 kdeconnect 기능이 꺼진다 */
  kdeconnect?: { url: string | null; tokenFile: string | null; inboxDir: string | null };
  /** 버전 저장소 (11단계, ADR 046). 없으면 `<dataDir>/versions`. 파일 볼륨 밖이어야 한다 */
  versionsDir?: string;
  /** 테스트: 외부 변경 디바운스 */
  versionsDebounceMs?: number;
  /** 전체 백업 (14단계, ADR 054). url이 없으면 백업 기능이 꺼진다 */
  backup?: {
    url: string | null;
    tokenFile: string | null;
    /** backup 컨테이너와 공유하는 staging 볼륨 */
    stagingDir: string;
    /** 전체 복원 때 gateway가 내용을 바꿀 볼륨 (backup 소스 ID → gateway 경로) */
    volumes: Partial<Record<SourceId, string>>;
    /** memory 프로필(hindsight)을 쓰는가 */
    hindsight: boolean;
    /** 마법사 아카이브 업로드 상한 */
    uploadMaxBytes: number;
  };
  /** 새 버전 확인용 GitHub 저장소 (`owner/repo`) */
  releaseRepo?: string;
}

export interface Core {
  config: CoreConfig;
  db: Database;
  logger: Logger;
  secrets: SecretStore;
  keys: SystemKeys;
  audit: AuditService;
  owner: OwnerService;
  settings: SettingsService;
  sessions: SessionService;
  notifications: NotificationService;
  bus: NotificationBus;
  modules: ModuleRegistry;
  limiter: LoginLimiter;
  challenges: ChallengeStore;
  webauthn: WebAuthnAdapter;
  setupToken: SetupTokenManager;
  jobs: JobRunner;
  accounts: AccountService;
  davPasswords: DavPasswordService;
  search: SearchService;
  llm: LlmService;
  agent: AgentService;
  /** 답변 피드백 (T15.18) */
  agentFeedback: FeedbackService;
  /** 웹 검색 연결 테스트 (ADR 061). 현재 설정의 백엔드로 검색 한 번 */
  webSearchTest: () => Promise<{ ok: boolean; message: string }>;
  mcp: McpManager;
  memory: MemoryService;
  skills: () => Promise<SkillCatalog>;
  /** 내부 LLM 프록시 토큰 (메모리를 쓸 때만) */
  llmProxyToken: string | null;
  /** 문서 실행기 (compose에 docrunner가 없으면 null) */
  docs: ModuleDocRunner | null;
  /** 터미널 세션 (7단계) */
  terminal: TerminalService;
  /** terminal 서비스와 공유하는 내부 토큰 (내부 콜백 확인용, 없으면 null) */
  terminalToken: string | null;
  monitor: MonitorService;
  /** 폰 연결 (8단계) */
  kdeconnect: KdeconnectService;
  /** 모듈 사이 항목 참조 (10단계, ADR 044) */
  resources: ModuleResources;
  /** AI 금지 폴더 (10단계, ADR 045) */
  aiPolicy: AiPolicyService;
  /** AI 액션 실행기 (10단계, ADR 045) */
  aiActions: AiActionService;
  /** 버전 히스토리 (11단계, ADR 046, 047) */
  versions: VersionService;
  /** 공유 링크 (11단계, ADR 048) */
  share: ShareService;
  /** 자동화 (12단계, ADR 050) */
  automation: AutomationService;
  /** 자동화 웹훅 보내기 대상 (ADR 056) */
  automationDestinations: DestinationService;
  /** PWA 공유 타깃 저장 (13단계, ADR 053) */
  shareTargets: ShareTargetService;
  /** 빠른 메모 + API 토큰 (13단계, ADR 053) */
  capture: CaptureService;
  /** 전체 백업 (14단계, ADR 054) */
  backup: BackupService;
  /** 전체 복원 (14단계) */
  restore: RestoreService;
  /** 유지보수 모드 (전체 복원 중) */
  maintenance: MaintenanceService;
  /** 업그레이드 기록과 새 버전 확인 (ADR 055) */
  updates: UpdateService;
  /** 모듈 + 코어 서비스 상태 (`/api/modules/health`, monitor) */
  moduleHealth: () => Promise<Record<string, HealthStatus>>;
  /** 현재 적용 중인 IP allowlist */
  allowlist: () => IpAllowlist;
  /** 실효 공개 주소 (owner 설정 → 환경변수) */
  publicOrigin: () => Promise<string | null>;
}

export interface CreateCoreOptions {
  config: CoreConfig;
  db: Database;
  box: SecretBox;
  logger: Logger;
  jobs: JobRunner;
  modules: ServerModule[];
  webauthn?: WebAuthnAdapter;
  push?: PushSender;
  limiter?: LoginLimiter;
  /** 외부 HTTP 호출 (테스트용) */
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  /** 테스트: 검색 엔진을 바꿔 끼운다 (config.search보다 우선) */
  searchEngine?: SearchEngine;
  /** 테스트: Hindsight 클라이언트 fetch */
  memoryFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** 테스트: terminal 서비스 클라이언트 (config.terminal보다 우선) */
  terminalClient?: TerminalClient;
  /** 테스트: Docker API 클라이언트 */
  dockerClient?: DockerClient;
  /** 테스트: kdeconnect 브리지 클라이언트 */
  kdeconnectClient?: KdeconnectClient;
  /** 마스터 키 원문 (백업 지문, 복원 때 내부 토큰 재암호화). 테스트에서 없으면 임의 키 */
  masterKeyBytes?: Uint8Array;
  /** 테스트: backup 서비스 클라이언트 (config.backup보다 우선) */
  backupClient?: BackupClient;
  /** 테스트: 자동화 웹훅 보내기 HTTP 요청 */
  webhookPoster?: Poster;
  /** 테스트: 웹 검색 백엔드(SearXNG/Exa) HTTP 요청 */
  webSearchFetch?: HttpFetch;
  /** 프로세스 수명 제어 (main.ts). 유지보수 모드에서 워커를 멈추고, 전체 복원 뒤 다시 시작한다 */
  lifecycle?: {
    pauseWorkers: () => Promise<void>;
    resumeWorkers: () => Promise<void>;
    exit: () => void;
  };
}

export async function createCore(opts: CreateCoreOptions): Promise<Core> {
  const { db, logger, config } = opts;
  const secrets = createSecretStore(db, opts.box);
  const keys = await ensureSystemKeys(secrets);
  if (keys.created.length > 0) logger.info({ created: keys.created }, "generated system keys");

  const audit = createAuditService(db, logger);
  const owner = createOwnerService(db);
  const settings = createSettingsService(db, secrets);
  const bus = new NotificationBus();
  // 12단계: 자동화 (ADR 050). 모듈과 kdeconnect가 먼저 만들어지므로 늦게 연결한다
  let automationRef: AutomationService | null = null;

  const publicOrigin = async () => (await owner.get())?.publicOrigin ?? config.envPublicOrigin;

  const subject =
    config.pushSubject ??
    (config.envPublicOrigin?.startsWith("https://") === true
      ? config.envPublicOrigin
      : "mailto:desk-station@example.com");

  const notifications = createNotificationService({
    db,
    logger,
    bus,
    jobs: opts.jobs,
    push: opts.push ?? createWebPushSender(keys.vapid, subject),
    alwaysBoth: async () => (await settings.getValues("notifications"))["alwaysBoth"] === true,
  });
  await opts.jobs.register(DELIVER_JOB, async (data) => {
    const parsed = z
      .object({ id: z.uuid(), channel: z.enum(["auto", "toast", "push", "both"]).optional() })
      .parse(data);
    await notifications.deliver(parsed.id, parsed.channel);
  });

  const accounts = createAccountService({
    db,
    secrets,
    logger: logger.child({ svc: "accounts" }),
    notifications,
    bus,
    endpoints: config.oauthEndpoints,
    publicOrigin,
    ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
  });
  await opts.jobs.register(ACCOUNTS_CHECK_JOB, () => accounts.checkAll());
  // 6시간마다 리프레시 토큰이 살아 있는지 확인한다 (T3.5)
  await opts.jobs.schedule(ACCOUNTS_CHECK_JOB, "17 */6 * * *");

  let engine: SearchEngine | null = opts.searchEngine ?? null;
  const meiliUrl = config.search?.meiliUrl ?? null;
  if (engine === null && meiliUrl !== null) {
    const { key, created } = await ensureMeiliKey(secrets, {
      override: config.search?.masterKey ?? null,
      keyFile: config.search?.keyFile ?? null,
    });
    if (created) logger.info({ created: [MEILI_KEY_NAME] }, "generated search engine key");
    engine = new MeiliEngine({
      url: meiliUrl,
      apiKey: key,
      ...(config.search?.indexPrefix === undefined ? {} : { prefix: config.search.indexPrefix }),
    });
  }
  // 모듈이 로드되기 전에 만든다 (ctx.search). 소스 목록은 모듈 로드 뒤에 읽는다.
  let registry: ModuleRegistry | null = null;
  const search = createSearchService({
    db,
    logger: logger.child({ svc: "search" }),
    jobs: opts.jobs,
    bus,
    engine,
    sources: () => registry?.searchSources() ?? [],
  });

  // 6단계: llm 코어 (ADR 034)
  const llm = createLlmService({
    db,
    secrets,
    settings,
    notifications,
    logger: logger.child({ svc: "llm" }),
    ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    allowInternalHosts: config.allowInternalHosts ?? [],
  });
  const moduleLlm: ModuleLlm = {
    available: (purpose) => llm.available(toPurpose(purpose)),
    generateText: async (req) => {
      const { model } = await llm.getModel(toPurpose(req.purpose));
      const r = await generateText({
        model,
        ...(req.system === undefined ? {} : { instructions: req.system }),
        prompt: req.prompt,
        maxOutputTokens: Math.min(req.maxOutputTokens ?? 2048, 16_384),
        maxRetries: 1,
        ...(req.signal === undefined ? {} : { abortSignal: req.signal }),
      });
      return { text: r.text };
    },
  };

  // 문서 실행기 (ADR 033): 토큰은 gateway가 만들어 docrunner와 공유하는 파일로 넘긴다
  let docs: ModuleDocRunner | null = null;
  const dr = config.docrunner;
  if (dr !== undefined && dr.url !== null) {
    // docrunner(uid 10001)가 그룹 권한으로 읽는다 (gateway는 group_add 10001, ADR 037)
    const { token } = await ensureInternalToken(secrets, "docs.runner_token", dr.tokenFile, 0o640);
    // 볼륨을 gateway가 먼저 만들었으면 소유자가 node라 docrunner가 못 읽는다. 그룹을 docrunner(10001)로 맞춘다
    if (dr.tokenFile !== null) {
      await shareWithGroup(path.dirname(dr.tokenFile), DOCRUNNER_GID, 0o2750, logger);
      await shareWithGroup(dr.tokenFile, DOCRUNNER_GID, 0o640, logger);
    }
    await shareWithGroup(dr.scratchDir, DOCRUNNER_GID, 0o2770, logger);
    docs = createDocRunnerClient({
      url: dr.url,
      token: () => token,
      scratchDir: dr.scratchDir,
      ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    });
  }

  // 터미널 (ADR 038): 내부 토큰은 gateway가 만들어 terminal과 공유하는 파일로 넘긴다 (같은 UID 1000, 0600)
  let terminalClient: TerminalClient | null = opts.terminalClient ?? null;
  let terminalToken: string | null = null;
  const tc = config.terminal;
  if (terminalClient === null && tc !== undefined && tc.url !== null) {
    terminalToken = (await ensureInternalToken(secrets, "terminal.token", tc.tokenFile)).token;
    const tok = terminalToken;
    terminalClient = createTerminalClient({
      url: tc.url,
      token: () => tok,
      ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    });
  }

  // 폰 연결 (ADR 040): 브리지 토큰은 gateway가 만들어 kdeconnect와 공유하는 파일로 넘긴다 (같은 UID 1000, 0600)
  let kdeClient: KdeconnectClient | null = opts.kdeconnectClient ?? null;
  const kc = config.kdeconnect;
  if (kdeClient === null && kc !== undefined && kc.url !== null) {
    const tok = (await ensureInternalToken(secrets, "kdeconnect.token", kc.tokenFile)).token;
    kdeClient = createKdeconnectClient({
      url: kc.url,
      token: () => tok,
      ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    });
  }
  const kdeconnect = createKdeconnectService({
    client: kdeClient,
    settings: () => settings.getValues(KDECONNECT_MODULE_ID),
    audit,
    notifications,
    bus,
    search: search.moduleApi(),
    logger: logger.child({ svc: "kdeconnect" }),
    filesRoot: path.join(config.dataDir, "files"),
    inboxDir: kc?.inboxDir ?? null,
    emit: (id, e) => automationRef?.emit(id, e),
  });

  // 장기 메모리 토큰 (ADR 036): LLM 프록시 토큰과 Hindsight API 키
  let llmProxyToken: string | null = null;
  let hindsight: HindsightClient | null = null;
  const mem = config.memory;
  if (mem !== undefined && mem.hindsightUrl !== null) {
    const dir = mem.keysDir;
    llmProxyToken = (
      await ensureInternalToken(
        secrets,
        "agent.memory.llm_token",
        dir === null ? null : path.join(dir, "llm.token"),
      )
    ).token;
    const apiKey = (
      await ensureInternalToken(
        secrets,
        "agent.memory.api_key",
        dir === null ? null : path.join(dir, "api.key"),
      )
    ).token;
    hindsight = new HindsightClient({
      baseUrl: mem.hindsightUrl,
      apiKey: () => Promise.resolve(apiKey),
      ...(opts.memoryFetch === undefined ? {} : { fetchFn: opts.memoryFetch }),
    });
  }

  // 10단계: 모듈 사이 항목 참조와 AI 금지 폴더 (ADR 044, 045). 제공자 목록은 모듈 로드 뒤에 읽는다.
  let aiActionsRef: AiActionService | null = null;
  const resources = createResourceService({
    providers: () => registry?.resourceProviders() ?? new Map(),
    onRemoved: async (items) => {
      await aiActionsRef?.onRemoved(items);
    },
    logger: logger.child({ svc: "resources" }),
  });
  const aiPolicy = createAiPolicyService({ db, resources: () => resources });

  // 11단계: 버전 히스토리 (ADR 046, 047)와 공유 링크 (ADR 048)
  const filesRoot = path.join(config.dataDir, "files");
  const versions = createVersionService({
    db,
    logger: logger.child({ svc: "versions" }),
    audit,
    filesRoot,
    versionsDir: config.versionsDir ?? path.join(config.dataDir, "versions"),
    getSettings: () => settings.getValues(VERSIONS_MODULE_ID),
    saveSettings: async (values) => {
      await settings.save(VERSIONS_MODULE_ID, values, {});
    },
    notesVault: async () => {
      if (!settings.has("notes")) return null;
      const v = (await settings.getValues("notes"))["vaultPath"];
      return typeof v === "string" ? v : "/Notes";
    },
    ...(config.versionsDebounceMs === undefined ? {} : { debounceMs: config.versionsDebounceMs }),
  });
  const share = createShareService({
    db,
    logger: logger.child({ svc: "share" }),
    audit,
    filesRoot,
    getSettings: () => settings.getValues(SHARE_MODULE_ID),
    subscribe: (fn) => settings.subscribe(SHARE_MODULE_ID, fn),
  });

  const versionApi = versions.moduleApi();
  const modules = loadModules({
    versions: {
      ...versionApi,
      capture: async (p, o) => {
        // 자동화가 쓴 경로를 기억해 감시자 이벤트가 같은 규칙을 다시 일으키지 않게 한다 (T12.10)
        if (o.source === "automation") automationRef?.noteWrite(p);
        return versionApi.capture(p, o);
      },
    },
    automation: { emit: (id, e) => automationRef?.emit(id, e) },
    llm: moduleLlm,
    docs,
    resources,
    aiPolicy: { check: (t) => aiPolicy.check(t) },
    builtin: CORE_MODULES,
    modules: opts.modules,
    settings,
    notifications,
    audit,
    logger,
    db,
    bus,
    jobs: opts.jobs,
    paths: { data: config.dataDir, cache: config.cacheDir },
    accounts: accounts.moduleApi(),
    localDav:
      config.radicaleUrl === null
        ? null
        : {
            homeUrl: `${config.radicaleUrl.replace(/\/$/, "")}/${DAV_USERNAME}/`,
            headers: { "X-Remote-User": DAV_USERNAME },
          },
    publicOrigin,
    timezone: async () => (await owner.get())?.timezone ?? "UTC",
    search: search.moduleApi(),
  });
  registry = modules;
  await llm.seedPrices().catch((err: unknown) => logger.warn({ err }, "price seed failed"));

  await opts.jobs.register(VERSIONS_PRUNE_JOB, async () => {
    await versions.prune();
  });
  await opts.jobs.schedule(VERSIONS_PRUNE_JOB, "23 3 * * *");
  await opts.jobs.register(VERSIONS_BASELINE_JOB, async () => {
    await versions.baseline();
  });
  const enqueueBaseline = () =>
    void opts.jobs
      .enqueue(VERSIONS_BASELINE_JOB, {}, { singletonKey: VERSIONS_BASELINE_JOB })
      .catch((err: unknown) => logger.warn({ err }, "versions baseline enqueue failed"));
  // 처음 켤 때와 대상(노트 볼트, 기준 폴더, 켜기)이 바뀔 때 기준 버전을 만든다 (T11.6)
  settings.subscribe(VERSIONS_MODULE_ID, enqueueBaseline);
  settings.subscribe("notes", enqueueBaseline);
  await opts.jobs.register(SHARE_SWEEP_JOB, async () => {
    await share.sweep();
  });
  await opts.jobs.schedule(SHARE_SWEEP_JOB, "37 3 * * *");

  const aiActions = createAiActionService({
    db,
    llm,
    resources,
    policy: aiPolicy,
    settings: async () =>
      aiActionSettingsSchema.parse(
        await settings.getValues(AI_ACTIONS_MODULE_ID).catch(() => ({})),
      ),
    timezone: async () => (await owner.get())?.timezone ?? "UTC",
    logger: logger.child({ svc: "ai-actions" }),
  });
  aiActionsRef = aiActions;
  await opts.jobs.register(AI_CACHE_SWEEP_JOB, async () => {
    const r = await aiActions.sweep();
    if (r.expired + r.orphaned > 0) logger.info(r, "ai action cache swept");
  });
  await opts.jobs.schedule(AI_CACHE_SWEEP_JOB, "41 4 * * *");

  const sessions = createSessionService(db, keys.sessionKey);

  // 6단계: 에이전트 (ADR 035)
  const mcp = createMcpManager({
    db,
    secrets,
    audit,
    notifications,
    logger: logger.child({ svc: "mcp" }),
    allowInternalHosts: config.allowInternalHosts ?? [],
    ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    stdioTransport:
      terminalClient === null
        ? null
        : (id) => {
            const client = terminalClient;
            return createWsMcpTransport(() => client.openMcp(id));
          },
  });
  const terminal = createTerminalService({
    client: terminalClient,
    settings: () => settings.getValues(TERMINAL_MODULE_ID),
    audit,
    logger: logger.child({ svc: "terminal" }),
    sessionAlive: async (id) => (await sessions.list()).some((s) => s.id === id),
  });
  const memory = createMemoryService({
    db,
    client: hindsight,
    jobs: opts.jobs,
    audit,
    logger: logger.child({ svc: "memory" }),
    settings: () => settings.getValues(AGENT_MODULE_ID),
    toolModule: (name) => modules.agentTools().find((t) => t.name === name)?.moduleId ?? null,
  });
  const skillSources = (): SkillSource[] => [
    { kind: "user", id: "user", dir: path.join(config.dataDir, "files", ".agent", "skills") },
    ...modules.skillDirs().map((m) => ({ kind: "module" as const, id: m.moduleId, dir: m.dir })),
    { kind: "bundled", id: "bundled", dir: fileURLToPath(BUNDLED_SKILLS_DIR) },
  ];
  let catalogCache: { at: number; value: Promise<SkillCatalog> } | null = null;
  const skills = () => {
    // 변경 감지: 짧게 캐시하고 다시 읽는다 (사용자가 SMB/notes로 고친 스킬은 다음 run부터)
    if (catalogCache === null || Date.now() - catalogCache.at > 5000)
      catalogCache = { at: Date.now(), value: loadSkillCatalog(skillSources()) };
    return catalogCache.value;
  };
  const agentSettings = () =>
    settings.getValues(AGENT_MODULE_ID).then((v) => agentSettingsSchema.parse(v));
  // 웹 검색 백엔드 (ADR 061). 설정이 off거나 필요한 값(SearXNG 주소, Exa 키)이 없으면 도구를 등록하지 않는다
  const webSearchBackend = async (
    backend: AgentSettings["webSearchBackend"],
  ): Promise<SearchBackend | null> => {
    const fetchOpt = opts.webSearchFetch === undefined ? {} : { fetch: opts.webSearchFetch };
    if (backend === "searxng") {
      const baseUrl = config.webSearch?.searxngUrl ?? null;
      return baseUrl === null ? null : searxngBackend({ baseUrl, ...fetchOpt });
    }
    if (backend === "exa") {
      const apiKey = await settings.getSecret(AGENT_MODULE_ID, "exaApiKey");
      return apiKey === null || apiKey.trim() === ""
        ? null
        : exaBackend({ apiKey: apiKey.trim(), ...fetchOpt });
    }
    return null;
  };
  const webSearchTest = async (): Promise<{ ok: boolean; message: string }> => {
    const { webSearchBackend: id } = await agentSettings();
    if (id === "off") return { ok: false, message: "웹 검색이 꺼져 있습니다" };
    const backend = await webSearchBackend(id);
    if (backend === null)
      return {
        ok: false,
        message: id === "exa" ? "Exa API 키가 없습니다" : "SEARXNG_URL이 설정되지 않았습니다",
      };
    try {
      const r = await backend.search(
        { query: "Desk Station", count: 1 },
        AbortSignal.timeout(15_000),
      );
      return { ok: true, message: `연결됨: 결과 ${r.results.length}개` };
    } catch (err) {
      // 백엔드 오류 메시지는 키/응답 본문을 담지 않는다 (web-search.ts)
      return { ok: false, message: err instanceof Error ? err.message : "검색 실패" };
    }
  };
  const toolProvider = async (ctx: RunContext): Promise<AgentToolEntry[]> => {
    const entries: AgentToolEntry[] = modules.agentTools().map(fromModuleTool);
    entries.push(searchTool(search, aiPolicy));
    entries.push(...skillTools(skills, ctx));
    entries.push(...memory.tools(ctx.runId, ctx.settings));
    entries.push(...mcpAdminTools(mcp));
    entries.push(
      ...automationTools({
        automation: () => automationRef,
        notifications,
        alwaysBoth: async () => (await settings.getValues("notifications"))["alwaysBoth"] === true,
        isTainted: ctx.isTainted,
      }),
    );
    entries.push(...webTools());
    const searchBackend = await webSearchBackend(ctx.settings.webSearchBackend);
    if (searchBackend !== null) entries.push(webSearchTool(searchBackend));
    if (terminalClient !== null) {
      const ts = await terminal.settings().catch(() => null);
      if (ts !== null)
        entries.push(
          ...terminalTools({ client: terminalClient, settings: ts, catalog: skills, ctx }),
        );
    }
    if (kdeconnect.configured) {
      const ks = await kdeconnect.settings().catch(() => null);
      if (ks !== null) entries.push(...kdeconnectTools({ service: kdeconnect, settings: ks }));
    }
    const remote = await mcp.tools().catch(() => ({ entries: [], errors: [] }));
    for (const e of remote.entries) if (!entries.some((x) => x.name === e.name)) entries.push(e);
    return entries;
  };
  const agent = createAgentService({
    db,
    llm,
    jobs: opts.jobs,
    bus,
    notifications,
    audit,
    settings,
    logger: logger.child({ svc: "agent" }),
    timezone: async () => (await owner.get())?.timezone ?? "UTC",
    memory: memory.configured ? memory.hooks(agentSettings) : null,
    skills: async (st) =>
      (await skills()).skills
        .filter((s) => skillEnabled(s, st))
        .map((s) => ({ name: s.name, description: s.description })),
    preloadSkills: async (text, runSkills) => {
      const { names, rest } = extractSkillDirectives(text, new Set(runSkills.map((s) => s.name)));
      const cat = await skills();
      const loaded = names.flatMap((n) => {
        const s = cat.skills.find((x) => x.name === n);
        return s === undefined ? [] : [{ name: s.name, body: s.body }];
      });
      return { rest: rest === "" ? text : rest, loaded };
    },
    tools: toolProvider,
  });
  await opts.jobs.register(AGENT_RUN_JOB, async (data) => {
    const { runId } = z.object({ runId: z.uuid() }).parse(data);
    await agent.execute(runId);
  });

  const automationDestinations = createDestinationService({
    secrets,
    audit,
    poster: opts.webhookPoster ?? createPinnedPoster(),
  });
  const automation = createAutomationService({
    db,
    logger: logger.child({ svc: "automation" }),
    audit,
    notifications,
    bus,
    jobs: opts.jobs,
    secrets,
    llm,
    agent,
    resources,
    aiPolicy,
    destinations: automationDestinations,
    settings: () => settings.getValues(AUTOMATION_MODULE_ID),
    timezone: async () => (await owner.get())?.timezone ?? "UTC",
    publicOrigin,
    moduleDefs: () => modules.automationDefs(),
    // 🔒 규칙/알림 설정 도구는 자동화 동작, 에이전트 단계 도구 범위, 허용 목록 후보에서 뺀다 (ADR 057)
    tools: async () =>
      (
        await toolProvider({
          runId: "00000000-0000-0000-0000-000000000000",
          settings: await agentSettings(),
          skills: [],
          isTainted: () => false,
          markTainted: () => undefined,
        })
      ).filter((t) => !isAutomationAdminTool(t.name)),
  });
  automationRef = automation;
  await opts.jobs.register(AUTOMATION_RUN_JOB, async (data) => {
    const { runId } = z.object({ runId: z.uuid() }).parse(data);
    await automation.execute(runId);
  });
  await opts.jobs.register(AUTOMATION_TICK_JOB, async (data) => {
    const { ruleId } = z.object({ ruleId: z.uuid() }).parse(data);
    await automation.tick(ruleId);
  });
  await opts.jobs.register(AUTOMATION_EXPIRE_JOB, async () => {
    await automation.expire();
  });
  await opts.jobs.schedule(AUTOMATION_EXPIRE_JOB, "*/10 * * * *");

  // 13단계: 공유 타깃 (ADR 053). 에이전트 새 대화는 실행 루프가 코어에 있어 코어가 저장한다
  if (modules.get(AGENT_MODULE_ID)?.manifest.shareTargets?.some((t) => t.id === "agent.chat"))
    modules.addCoreShareHandler(agentShareHandler({ agent, llm, filesRoot }));
  const shareTargets = createShareTargetService({
    entries: () => modules.shareTargets(),
    audit,
    logger: logger.child({ svc: "share-target" }),
  });
  const capture = createCaptureService({
    db,
    audit,
    getSettings: () => settings.getValues(CAPTURE_MODULE_ID),
    subscribe: (fn) => settings.subscribe(CAPTURE_MODULE_ID, fn),
    shareTargets: () => shareTargets,
  });

  // 14단계: 전체 백업 (ADR 054). 토큰은 gateway가 만들어 backup 컨테이너와 공유하는 파일로 넘긴다 (같은 UID 1000, 0600)
  const masterKeyBytes = opts.masterKeyBytes ?? new Uint8Array(randomBytes(32));
  const journal = readJournal();
  const bk = config.backup;
  let backupClient: BackupClient | null = opts.backupClient ?? null;
  if (backupClient === null && bk !== undefined && bk.url !== null) {
    const tok = (await ensureInternalToken(secrets, "backup.token", bk.tokenFile)).token;
    backupClient = createBackupClient({
      url: bk.url,
      token: () => tok,
      ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    });
  }
  const masterKeyInfo = {
    source: config.masterKey.source,
    fingerprint: masterKeyFingerprint(masterKeyBytes),
  };
  const backup = createBackupService({
    db,
    secrets,
    audit,
    notifications,
    logger: logger.child({ svc: "backup" }),
    jobs: opts.jobs,
    client: backupClient,
    config: {
      stagingDir: bk?.stagingDir ?? path.join(config.dataDir, "backup-staging"),
      filesRoot,
      appVersion: APP_VERSION,
      journal,
      masterKey: masterKeyInfo,
      // memory 프로필이 꺼져 있으면 경고 없이 건너뛴다
      hindsight: async () => bk?.hindsight === true && (await memory.health())?.status === "ok",
    },
    getSettings: () => settings.getValues(BACKUP_MODULE_ID),
    timezone: async () => (await owner.get())?.timezone ?? "UTC",
    publicOrigin,
  });
  const lifecycle = opts.lifecycle;
  const maintenance = createMaintenanceService({
    configDir: config.configDir,
    stopBackground: async () => {
      await lifecycle?.pauseWorkers();
    },
    resumeBackground: async () => {
      await lifecycle?.resumeWorkers();
    },
  });
  // 복원이 중간에 끊긴 채 다시 떴다: 반쯤 바뀐 데이터에 쓰지 않게 워커를 멈춘 채로 둔다 (CLI 복원 안내)
  if (maintenance.state() !== null) {
    logger.error("previous full restore did not finish; staying in maintenance mode");
    await lifecycle?.pauseWorkers();
  }
  let haltWrites: (() => Promise<void>) | null = null;
  const restore = createRestoreService({
    db,
    secrets,
    audit,
    logger: logger.child({ svc: "restore" }),
    client: backupClient,
    backup,
    maintenance,
    config: {
      configDir: config.configDir,
      stagingDir: bk?.stagingDir ?? path.join(config.dataDir, "backup-staging"),
      volumes: bk?.volumes ?? {},
      masterKey: { key: masterKeyBytes, ...masterKeyInfo },
      appVersion: APP_VERSION,
      journal,
      hindsight: bk?.hindsight ?? false,
    },
    publicOrigin,
    exit: () => (lifecycle === undefined ? undefined : lifecycle.exit()),
    haltWrites: () => haltWrites?.() ?? Promise.resolve(),
  });
  const updates = createUpdateService({
    db,
    audit,
    notifications,
    logger: logger.child({ svc: "updates" }),
    configDir: config.configDir,
    appVersion: APP_VERSION,
    enabled: async () => (await backup.settings()).updateCheck,
    repo: config.releaseRepo ?? DEFAULT_RELEASE_REPO,
    ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
  });
  await opts.jobs.register(BACKUP_TICK_JOB, async () => {
    if (maintenance.state() !== null) return;
    await backup
      .startBackup({ trigger: "schedule" })
      .catch((err: unknown) =>
        logger.warn({ err: err instanceof Error ? err.message : err }, "scheduled backup skipped"),
      );
  });
  await opts.jobs.register(BACKUP_CHECK_JOB, async () => {
    if (maintenance.state() === null) await backup.runCheck();
  });
  await opts.jobs.register(BACKUP_SWEEP_JOB, async () => {
    await backup.sweep();
  });
  await opts.jobs.register(BACKUP_REQUEST_JOB, async (data) => {
    const d = z
      .object({
        requestId: z.uuid(),
        trigger: z.enum(["manual", "pre_upgrade", "cli"]),
        targetId: z.uuid().optional(),
      })
      .parse(data);
    await backup
      .startBackup({
        trigger: d.trigger,
        requestId: d.requestId,
        ...(d.targetId === undefined ? {} : { targetId: d.targetId }),
      })
      .catch(async (err: unknown) => {
        // 시작도 못 했으면(저장소/암호 없음) CLI가 기다리지 않게 실패 기록을 남긴다
        await db.insert(schema.backupRuns).values({
          kind: "backup",
          trigger: d.trigger,
          status: "failed",
          finishedAt: new Date(),
          message: err instanceof Error ? err.message : "백업을 시작하지 못했습니다",
          meta: { requestId: d.requestId },
        });
      });
  });
  await opts.jobs.register(UPDATE_CHECK_JOB, async () => {
    if ((await backup.settings()).updateCheck) await updates.check();
  });
  await opts.jobs.schedule(UPDATE_CHECK_JOB, "11 6 * * *");

  // IP allowlist: 환경변수 > 설정 값 > 기본(사설망)
  let allowlist = createAllowlist(config.ipAllowlistOverride ?? DEFAULT_ALLOWLIST);
  const applyAllowlist = (entries: unknown) => {
    if (config.ipAllowlistOverride !== null) return;
    if (
      Array.isArray(entries) &&
      entries.every((e) => typeof e === "string") &&
      entries.length > 0
    ) {
      allowlist = createAllowlist(entries);
    }
  };
  applyAllowlist((await settings.getValues("security"))["ipAllowlist"]);
  settings.subscribe("security", (v) => applyAllowlist(v["ipAllowlist"]));
  // 자기 자신을 잠그는 설정은 저장하지 않는다.
  settings.setValidator("security", (v, req) => {
    const entries = v["ipAllowlist"];
    if (!Array.isArray(entries) || req === null) return null;
    const next = createAllowlist(entries.filter((e): e is string => typeof e === "string"));
    return next.allows(req.ip) ? null : "현재 접속 IP가 목록에 없어 저장하면 접속이 막힙니다";
  });

  // 모듈 + 코어 서비스 상태 (monitor, T7.12). 검색/메모리/MCP/docrunner/terminal도 함께 (T5.11, T6.44, T6.55, T6.59)
  const moduleHealth = async (): Promise<Record<string, HealthStatus>> => {
    const [mods, memH, mcpH, docsOk, termOk, kdeH, backupH] = await Promise.all([
      modules.health(),
      memory.health(),
      mcp.health(),
      docs === null ? Promise.resolve(null) : docs.health(),
      terminalClient === null ? Promise.resolve(null) : terminalClient.health(),
      kdeconnect.configured ? kdeconnect.health() : Promise.resolve(null),
      backupClient === null ? Promise.resolve(undefined) : backupClient.health(),
    ]);
    return {
      ...mods,
      ...(search.configured ? { search: await search.health() } : {}),
      ...(memH === null ? {} : { memory: memH }),
      ...(mcpH === null ? {} : { mcp: mcpH }),
      ...(docsOk === null
        ? {}
        : {
            docrunner: docsOk
              ? { status: "ok" as const }
              : { status: "down" as const, message: "docrunner가 응답하지 않습니다" },
          }),
      ...(termOk === null
        ? {}
        : {
            terminal: termOk
              ? { status: "ok" as const }
              : { status: "down" as const, message: "terminal 서비스가 응답하지 않습니다" },
          }),
      // 폰 연결은 선택 프로필(phone)이라 꺼져 있으면 degraded로만 표시한다. 원인(ECONNREFUSED 등)을 함께 보인다
      ...(kdeH === null
        ? {}
        : {
            kdeconnect: kdeH.ok
              ? { status: "ok" as const }
              : { status: "degraded" as const, message: kdeH.reason },
          }),
      ...(backupH === undefined
        ? {}
        : {
            "backup-service":
              backupH?.ok === true
                ? { status: "ok" as const }
                : { status: "down" as const, message: "backup 서비스가 응답하지 않습니다" },
          }),
    };
  };

  const mon = config.monitor;
  const dockerClient: DockerClient | null =
    opts.dockerClient ??
    (mon?.dockerProxyUrl == null
      ? null
      : createDockerClient({
          url: mon.dockerProxyUrl,
          ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
        }));
  const monitor = createMonitorService({
    docker: dockerClient,
    project: mon?.project ?? "desk-station",
    logger: logger.child({ svc: "monitor" }),
    diskPaths: [
      { label: "파일", path: path.join(config.dataDir, "files") },
      { label: "메일", path: path.join(config.dataDir, "mail") },
      { label: "설정", path: config.configDir },
      { label: "캐시", path: config.cacheDir },
      { label: "버전", path: config.versionsDir ?? path.join(config.dataDir, "versions") },
    ],
    usage: async () => llm.usageSummary("month", (await owner.get())?.timezone ?? "UTC"),
    versions: () => versions.usage(),
    backup: () => backup.monitorSummary(),
    moduleHealth,
  });

  const core: Core = {
    config,
    db,
    logger,
    secrets,
    keys,
    audit,
    owner,
    settings,
    sessions,
    notifications,
    bus,
    modules,
    limiter: opts.limiter ?? new LoginLimiter(),
    challenges: new ChallengeStore(),
    webauthn: opts.webauthn ?? simpleWebAuthn,
    setupToken: createSetupTokenManager({
      configDir: config.configDir,
      presetToken: config.presetSetupToken,
    }),
    jobs: opts.jobs,
    accounts,
    davPasswords: createDavPasswordService(db, keys.sessionKey),
    search,
    llm,
    agent,
    agentFeedback: createFeedbackService({ db, audit, memory }),
    webSearchTest,
    mcp,
    memory,
    skills,
    llmProxyToken,
    docs,
    terminal,
    terminalToken,
    monitor,
    kdeconnect,
    resources,
    aiPolicy,
    aiActions,
    versions,
    share,
    automation,
    automationDestinations,
    shareTargets,
    capture,
    backup,
    restore,
    maintenance,
    updates,
    moduleHealth,
    allowlist: () => allowlist,
    publicOrigin,
  };
  haltWrites = async () => {
    terminal.closeAll();
    kdeconnect.stop();
    search.stop();
    versions.stop();
    await modules.stop();
  };
  await modules.init();
  await backup
    .recover({ restored: maintenance.notice()?.reindex === true })
    .catch((err: unknown) => logger.warn({ err }, "backup recover failed"));
  if (maintenance.state() === null) {
    await backup
      .syncSchedules()
      .catch((err: unknown) => logger.warn({ err }, "backup schedule sync failed"));
    settings.subscribe(BACKUP_MODULE_ID, () => {
      void backup
        .syncSchedules()
        .catch((err: unknown) => logger.warn({ err }, "backup schedule sync failed"));
    });
  }
  await updates
    .recordStartup()
    .catch((err: unknown) => logger.warn({ err }, "upgrade record failed"));
  await automation
    .syncSchedules()
    .catch((err: unknown) => logger.warn({ err }, "automation schedule sync failed"));
  enqueueBaseline();
  await search.start();
  // 전체 복원 직후 첫 기동: 검색 인덱스는 백업하지 않으므로 다시 만든다
  if (search.configured && maintenance.takeReindex())
    await opts.jobs
      .enqueue(REINDEX_JOB, { jobId: randomUUID(), source: null, force: true })
      .catch((err: unknown) => logger.warn({ err }, "post-restore reindex enqueue failed"));
  kdeconnect.start();
  await agent.recover().catch((err: unknown) => logger.warn({ err }, "agent recover failed"));
  return core;
}
