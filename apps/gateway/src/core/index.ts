import type { Database } from "@desk/db";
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
import { createSearchService, type SearchService } from "../search/service.ts";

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

  const modules = loadModules({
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

  const core: Core = {
    config,
    db,
    logger,
    secrets,
    keys,
    audit,
    owner,
    settings,
    sessions: createSessionService(db, keys.sessionKey),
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
    allowlist: () => allowlist,
    publicOrigin,
  };
  await modules.init();
  await search.start();
  return core;
}
