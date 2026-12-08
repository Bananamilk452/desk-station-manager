import {
  serializeManifest,
  type HealthStatus,
  type ModuleManifest,
  type ResourceKind,
  type SerializedModule,
} from "@desk/module-sdk";
import {
  REAUTH_HEADER,
  type AgentToolDef,
  type LocalDav,
  type ModuleAccounts,
  type ModuleAiPolicy,
  type ModuleResources,
  type ResourceProviderDef,
  type ModuleContext,
  type ModuleFetch,
  type ModuleKv,
  type ModuleDocRunner,
  type ModuleLlm,
  type ModuleSearch,
  type ModuleVersions,
  type SearchSourceDef,
  type ServerModule,
  type AutomationTriggerDef,
  type AutomationActionDef,
  type ModuleAutomation,
  type ShareHandlerDef,
} from "@desk/module-sdk/server";
import type { ShareTargetEntry } from "../share-target/service.ts";
import { QUALIFIED_ID_PATTERN } from "@desk/module-sdk";
import { and, eq, moduleDb, schema, sql, type Database } from "@desk/db";
import type { AuditService } from "../core/audit.ts";
import type { SettingsService } from "../core/settings.ts";
import type { JobRunner } from "../jobs/queue.ts";
import type { Logger } from "../logger.ts";
import type { NotificationBus } from "../notifications/bus.ts";
import type { NotificationService } from "../notifications/service.ts";

// 모듈 로더 (T1.33). 시작할 때 매니페스트를 검증하고 라우트/설정/검색 소스/알림 카테고리/에이전트 도구를 등록한다.

export interface LoadedModule {
  manifest: ModuleManifest;
  server: ServerModule | null;
  ctx: ModuleContext;
  fetch: ModuleFetch | null;
  /** gateway 내장 모듈 (앱 런처에 나오지 않음) */
  builtin: boolean;
}

export interface ModuleRegistry {
  list: () => LoadedModule[];
  get: (id: string) => LoadedModule | undefined;
  serialized: () => SerializedModule[];
  health: () => Promise<Record<string, HealthStatus>>;
  searchSources: () => Array<SearchSourceDef & { moduleId: string }>;
  agentTools: () => Array<AgentToolDef & { moduleId: string }>;
  /** 모듈이 함께 배포하는 스킬 디렉터리 (SDK v6) */
  skillDirs: () => Array<{ moduleId: string; dir: string }>;
  /** 항목 종류별 제공자 (SDK v7) */
  resourceProviders: () => ReadonlyMap<ResourceKind, ResourceProviderDef>;
  /** 자동화 트리거/동작 (SDK v9) */
  automationDefs: () => {
    triggers: Array<AutomationTriggerDef & { moduleId: string }>;
    actions: Array<AutomationActionDef & { moduleId: string }>;
  };
  /** 공유 타깃: 매니페스트 shareTargets + 저장 핸들러가 짝을 이룬 것 (SDK v10) */
  shareTargets: () => ShareTargetEntry[];
  /**
   * 코어가 저장하는 공유 타깃 핸들러 (에이전트 새 대화처럼 실행 루프가 코어에 있는 모듈). 해당 모듈 매니페스트에
   * 같은 ID가 있어야 하고 모듈 핸들러와 겹치면 안 된다
   */
  addCoreShareHandler: (handler: ShareHandlerDef) => void;
  init: () => Promise<void>;
  stop: () => Promise<void>;
}

export interface LoadModulesDeps {
  builtin: ModuleManifest[];
  modules: ServerModule[];
  settings: SettingsService;
  notifications: NotificationService;
  audit: AuditService;
  logger: Logger;
  db: Database;
  bus: NotificationBus;
  jobs: JobRunner;
  paths: { data: string; cache: string };
  accounts: ModuleAccounts;
  localDav: LocalDav | null;
  publicOrigin: () => Promise<string | null>;
  timezone: () => Promise<string>;
  search: ModuleSearch;
  llm: ModuleLlm;
  docs: ModuleDocRunner | null;
  resources: ModuleResources;
  aiPolicy: ModuleAiPolicy;
  versions: ModuleVersions;
  automation: ModuleAutomation;
}

const KV_KEY_PATTERN = /^[A-Za-z0-9_.:/-]{1,200}$/;
const MODULE_EVENT_TYPE = /^[a-z][a-z0-9_.-]{0,63}$/;

function checkKvKey(key: string) {
  if (!KV_KEY_PATTERN.test(key)) throw new Error(`kv 키 형식 오류: ${key.slice(0, 40)}`);
}

function moduleKv(db: Database, moduleId: string): ModuleKv {
  const check = checkKvKey;
  const where = (key: string) =>
    and(eq(schema.moduleKv.moduleId, moduleId), eq(schema.moduleKv.key, key));
  return {
    get: async (key, valueSchema) => {
      check(key);
      const row = await db.query.moduleKv.findFirst({ where: where(key) });
      if (row === undefined) return null;
      const parsed = valueSchema.safeParse(row.value);
      return parsed.success ? parsed.data : null;
    },
    set: async (key, value) => {
      check(key);
      await db
        .insert(schema.moduleKv)
        .values({ moduleId, key, value })
        .onConflictDoUpdate({
          target: [schema.moduleKv.moduleId, schema.moduleKv.key],
          set: { value, updatedAt: sql`now()` },
        });
    },
    delete: async (key) => {
      check(key);
      await db.delete(schema.moduleKv).where(where(key));
    },
  };
}

export function loadModules(deps: LoadModulesDeps): ModuleRegistry {
  const loaded = new Map<string, LoadedModule>();
  const sources: Array<SearchSourceDef & { moduleId: string }> = [];
  const tools: Array<AgentToolDef & { moduleId: string }> = [];
  const providers = new Map<ResourceKind, ResourceProviderDef>();
  const autoTriggers: Array<AutomationTriggerDef & { moduleId: string }> = [];
  const autoActions: Array<AutomationActionDef & { moduleId: string }> = [];
  const shareHandlers = new Map<string, ShareHandlerDef>();
  // 모듈 SDK v4 (ADR 023): 같은 풀을 쓰는 스키마 없는 핸들. 모듈은 자기 테이블만 쓴다.
  const modDb = moduleDb(deps.db);

  const makeCtx = (manifest: ModuleManifest): ModuleContext => {
    const logger = deps.logger.child({ module: manifest.id });
    const queueName = (name: string) => {
      if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(name)) throw new Error(`작업 이름 형식 오류: ${name}`);
      return `${manifest.id}.${name}`;
    };
    return {
      paths: deps.paths,
      kv: moduleKv(deps.db, manifest.id),
      jobs: {
        register: (name, handler) => deps.jobs.register(queueName(name), handler),
        enqueue: (name, data, opts) => deps.jobs.enqueue(queueName(name), data, opts),
        schedule: (name, cron, data) => deps.jobs.schedule(queueName(name), cron, data),
      },
      accounts: deps.accounts,
      localDav: deps.localDav,
      publicOrigin: deps.publicOrigin,
      timezone: deps.timezone,
      db: modDb,
      search: deps.search,
      llm: deps.llm,
      docs: deps.docs,
      resources: deps.resources,
      aiPolicy: deps.aiPolicy,
      versions: deps.versions,
      automation: {
        emit: (triggerId, event) => {
          if (!triggerId.startsWith(`${manifest.id}.`))
            throw new Error(`자동화 트리거는 자기 것만 알립니다: ${triggerId}`);
          deps.automation.emit(triggerId, event);
        },
      },
      onNotificationAction: (category, handler) => {
        if (!category.startsWith(`${manifest.id}.`))
          throw new Error(`알림 액션은 자기 카테고리만 처리합니다: ${category}`);
        deps.notifications.registerActionHandler(category, (notificationId, actionId, info) =>
          handler({ notificationId, actionId, tag: info.tag, link: info.link }),
        );
      },
      publish: (type, data) => {
        if (!MODULE_EVENT_TYPE.test(type)) throw new Error(`이벤트 이름 형식 오류: ${type}`);
        deps.bus.broadcast({ event: "module", data: { moduleId: manifest.id, type, data } });
      },
      isReauthed: (request) => request.headers.get(REAUTH_HEADER) === "1",
      moduleId: manifest.id,
      logger: {
        debug: (o, m) => logger.debug(o, m),
        info: (o, m) => logger.info(o, m),
        warn: (o, m) => logger.warn(o, m),
        error: (o, m) => logger.error(o, m),
      },
      notify: async (input) => {
        await deps.notifications.notify(input);
      },
      getSettings: () =>
        manifest.settings?.scope === "system"
          ? deps.settings.getValues(manifest.id)
          : Promise.resolve({}),
      getSecret: (field) => deps.settings.getSecret(manifest.id, field),
      audit: (e) =>
        deps.audit.record({
          action: `${manifest.id}.${e.action}`,
          ...(e.target === undefined ? {} : { target: e.target }),
          ...(e.success === undefined ? {} : { success: e.success }),
          ...(e.meta === undefined ? {} : { meta: e.meta }),
        }),
    };
  };

  const add = (manifest: ModuleManifest, server: ServerModule | null, builtin: boolean) => {
    if (loaded.has(manifest.id)) throw new Error(`모듈 id 중복: ${manifest.id}`);
    const ctx = makeCtx(manifest);
    if (manifest.settings !== undefined) {
      deps.settings.register({
        moduleId: manifest.id,
        def: manifest.settings,
        ...(server?.onSettingsChange === undefined
          ? {}
          : {
              onChange: (v: Record<string, unknown>) =>
                server.onSettingsChange?.(v, ctx) ?? Promise.resolve(),
            }),
      });
    }
    for (const n of manifest.notifications ?? []) {
      deps.notifications.registerCategory({
        ...n,
        moduleId: manifest.id,
        moduleName: manifest.name,
      });
    }
    const fetch = server?.routes?.(ctx) ?? null;
    for (const s of server?.searchSources?.(ctx) ?? []) {
      if (!/^[a-z][a-z0-9-]{1,31}$/.test(s.id)) throw new Error(`검색 소스 id 형식 오류: ${s.id}`);
      if (sources.some((x) => x.id === s.id)) throw new Error(`검색 소스 id 중복: ${s.id}`);
      const src = s.connector?.source;
      if (src !== undefined && sources.some((x) => x.connector?.source === src))
        throw new Error(`검색 커넥터 중복: ${src}`);
      sources.push({ ...s, moduleId: manifest.id });
    }
    for (const t of server?.agentTools?.(ctx) ?? []) {
      // T6.18: 도구 이름은 모델에 그대로 보이므로 규칙과 중복을 시작할 때 막는다
      if (!/^[a-z][a-z0-9_]{1,63}$/.test(t.name))
        throw new Error(`에이전트 도구 이름 형식 오류: ${t.name}`);
      if (tools.some((x) => x.name === t.name))
        throw new Error(`에이전트 도구 이름 중복: ${t.name}`);
      tools.push({ ...t, moduleId: manifest.id });
    }
    for (const r of server?.resources?.(ctx) ?? []) {
      if (providers.has(r.kind)) throw new Error(`항목 종류 제공자 중복: ${r.kind}`);
      providers.set(r.kind, r);
    }
    // SDK v9: 자동화 트리거/동작. ID는 `<moduleId>.` 접두사, 동작은 같은 모듈의 에이전트 도구만 가리킨다
    const auto = server?.automation?.(ctx);
    const ownTools = new Set(tools.filter((t) => t.moduleId === manifest.id).map((t) => t.name));
    for (const t of auto?.triggers ?? []) {
      if (!QUALIFIED_ID_PATTERN.test(t.id) || !t.id.startsWith(`${manifest.id}.`))
        throw new Error(`자동화 트리거 '${t.id}'는 '${manifest.id}.'으로 시작해야 합니다`);
      if (autoTriggers.some((x) => x.id === t.id)) throw new Error(`자동화 트리거 중복: ${t.id}`);
      autoTriggers.push({ ...t, moduleId: manifest.id });
    }
    for (const a of auto?.actions ?? []) {
      if (!QUALIFIED_ID_PATTERN.test(a.id) || !a.id.startsWith(`${manifest.id}.`))
        throw new Error(`자동화 동작 '${a.id}'는 '${manifest.id}.'으로 시작해야 합니다`);
      if (!ownTools.has(a.tool))
        throw new Error(`자동화 동작 '${a.id}'의 도구 '${a.tool}'가 이 모듈에 없습니다`);
      if (autoActions.some((x) => x.id === a.id)) throw new Error(`자동화 동작 중복: ${a.id}`);
      autoActions.push({ ...a, moduleId: manifest.id });
    }
    // SDK v10: 공유 타깃 저장 핸들러는 자기 매니페스트 shareTargets의 ID만
    const declared = new Set((manifest.shareTargets ?? []).map((t) => t.id));
    for (const h of server?.shareHandlers?.(ctx) ?? []) {
      if (!declared.has(h.id))
        throw new Error(
          `공유 핸들러 '${h.id}'가 '${manifest.id}' 매니페스트 shareTargets에 없습니다`,
        );
      if (shareHandlers.has(h.id)) throw new Error(`공유 핸들러 중복: ${h.id}`);
      shareHandlers.set(h.id, h);
    }
    loaded.set(manifest.id, { manifest, server, ctx, fetch, builtin });
  };

  for (const m of deps.builtin) add(m, null, true);
  for (const s of deps.modules) add(s.manifest, s, false);

  return {
    list: () => [...loaded.values()],
    get: (id) => loaded.get(id),
    serialized: () =>
      [...loaded.values()].filter((m) => !m.builtin).map((m) => serializeManifest(m.manifest)),
    health: async () => {
      const out: Record<string, HealthStatus> = {};
      await Promise.all(
        [...loaded.values()].map(async (m) => {
          if (m.server?.health === undefined) return;
          try {
            out[m.manifest.id] = await withTimeout(m.server.health(m.ctx), 3000);
          } catch (err) {
            out[m.manifest.id] = {
              status: "down",
              message: err instanceof Error ? err.message : "health check failed",
            };
          }
        }),
      );
      return out;
    },
    searchSources: () => sources,
    agentTools: () => tools,
    resourceProviders: () => providers,
    automationDefs: () => ({ triggers: autoTriggers, actions: autoActions }),
    shareTargets: () =>
      [...loaded.values()].flatMap((m) =>
        (m.manifest.shareTargets ?? []).flatMap((def) => {
          const handler = shareHandlers.get(def.id);
          return handler === undefined
            ? []
            : [{ moduleId: m.manifest.id, icon: m.manifest.icon, def, handler }];
        }),
      ),
    addCoreShareHandler: (h) => {
      const owner = [...loaded.values()].find((m) =>
        (m.manifest.shareTargets ?? []).some((t) => t.id === h.id),
      );
      if (owner === undefined) throw new Error(`공유 타깃 '${h.id}'를 선언한 모듈이 없습니다`);
      if (shareHandlers.has(h.id)) throw new Error(`공유 핸들러 중복: ${h.id}`);
      shareHandlers.set(h.id, h);
    },
    skillDirs: () =>
      [...loaded.values()].flatMap((m) =>
        m.server?.agentSkills === undefined
          ? []
          : [{ moduleId: m.manifest.id, dir: m.server.agentSkills.dir }],
      ),
    init: async () => {
      for (const m of loaded.values()) {
        if (m.server?.init === undefined) continue;
        try {
          await m.server.init(m.ctx);
        } catch (err) {
          deps.logger.error({ err, module: m.manifest.id }, "module init failed");
        }
      }
    },
    stop: async () => {
      for (const m of loaded.values()) {
        if (m.server?.stop === undefined) continue;
        try {
          await m.server.stop(m.ctx);
        } catch (err) {
          deps.logger.error({ err, module: m.manifest.id }, "module stop failed");
        }
      }
    },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
