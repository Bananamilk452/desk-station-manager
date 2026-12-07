import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { unusableModuleDb } from "@desk/db/testing";
import {
  AccountAuthError,
  DEFAULT_MAIL_ENDPOINTS,
  REAUTH_HEADER,
  type ModuleContext,
  type NotificationActionHandler,
  type RemovedResource,
} from "@desk/module-sdk/server";

// 테스트 전용 ModuleContext: DB 없이 메모리 kv, 이벤트 기록, 임시 데이터 디렉터리.
// ctx.db는 쿼리하면 실패하는 핸들이다 (DB 테스트는 overrides로 실제 핸들을 넘긴다).

export interface FakeCtx extends ModuleContext {
  events: Array<{ type: string; data: unknown }>;
  audits: Array<{ action: string; target?: string }>;
  jobsSent: Array<{ name: string; data: Record<string, unknown> }>;
  /** ctx.search 호출 기록 (API v5) */
  searchCalls: Array<{ op: "changed" | "prefix" | "resync"; source: string; ids: string[] }>;
  /** ctx.resources.removed 호출 기록 (API v7) */
  removedResources: RemovedResource[];
  /** ctx.onNotificationAction 등록 (API v7) */
  actionHandlers: Map<string, NotificationActionHandler>;
  /** ctx.versions 호출 기록 (API v8) */
  versionCalls: Array<
    | { op: "capture"; path: string; source: string; phase: string; bundle: boolean }
    | { op: "moved"; from: string; to: string }
    | { op: "changed"; paths: string[] }
  >;
  /** ctx.automation.emit 호출 기록 (API v9) */
  automationEvents: Array<{ triggerId: string; data: Record<string, unknown> }>;
  base: string;
  settings: Record<string, unknown>;
  cleanup: () => Promise<void>;
}

export async function createFakeCtx(
  moduleId = "files",
  overrides: Partial<ModuleContext> = {},
): Promise<FakeCtx> {
  const base = await mkdtemp(path.join(tmpdir(), "desk-mod-"));
  const data = path.join(base, "data");
  const cache = path.join(base, "cache");
  await mkdir(path.join(data, "files"), { recursive: true });
  await mkdir(cache, { recursive: true });
  const kv = new Map<string, unknown>();
  const ctx: FakeCtx = {
    moduleId,
    base,
    events: [],
    audits: [],
    jobsSent: [],
    settings: {},
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    notify: () => Promise.resolve(),
    getSettings: () => Promise.resolve(ctx.settings),
    getSecret: () => Promise.resolve(null),
    audit: (e) => {
      ctx.audits.push(
        e.target === undefined ? { action: e.action } : { action: e.action, target: e.target },
      );
      return Promise.resolve();
    },
    paths: { data, cache },
    kv: {
      get: (key, schema) => {
        const parsed = schema.safeParse(kv.get(key));
        return Promise.resolve(parsed.success ? parsed.data : null);
      },
      set: (key, value) => {
        kv.set(key, JSON.parse(JSON.stringify(value)));
        return Promise.resolve();
      },
      delete: (key) => {
        kv.delete(key);
        return Promise.resolve();
      },
    },
    jobs: {
      register: () => Promise.resolve(),
      enqueue: (name, d) => {
        ctx.jobsSent.push({ name, data: d });
        return Promise.resolve();
      },
      schedule: () => Promise.resolve(),
    },
    publish: (type, d) => {
      ctx.events.push({ type, data: d });
    },
    isReauthed: (req) => req.headers.get(REAUTH_HEADER) === "1",
    accounts: {
      list: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      getAccessToken: (id) => Promise.reject(new AccountAuthError(id, "no account")),
      getCredentials: () => Promise.resolve(null),
      reportAuthFailure: () => Promise.resolve(),
      endpoints: () => ({
        googleApi: "https://www.googleapis.com",
        googlePeopleApi: "https://people.googleapis.com",
        microsoftGraph: "https://graph.microsoft.com",
        mail: DEFAULT_MAIL_ENDPOINTS,
      }),
    },
    localDav: null,
    publicOrigin: () => Promise.resolve(null),
    timezone: () => Promise.resolve("Asia/Seoul"),
    db: unusableModuleDb(),
    search: {
      changed: (source, ids) => {
        ctx.searchCalls.push({ op: "changed", source, ids });
        return Promise.resolve();
      },
      removePrefix: (source, prefix) => {
        ctx.searchCalls.push({ op: "prefix", source, ids: [prefix] });
        return Promise.resolve();
      },
      resync: (source) => {
        ctx.searchCalls.push({ op: "resync", source, ids: [] });
        return Promise.resolve();
      },
    },
    searchCalls: [],
    llm: {
      available: () => Promise.resolve(false),
      generateText: () => Promise.reject(new Error("llm not configured")),
    },
    docs: null,
    resources: {
      describe: () => Promise.resolve(null),
      read: () => Promise.resolve(null),
      removed: (items) => {
        ctx.removedResources.push(...items);
        return Promise.resolve();
      },
    },
    removedResources: [],
    aiPolicy: { check: () => Promise.resolve({ allowed: true }) },
    actionHandlers: new Map(),
    onNotificationAction: (category, handler) => {
      ctx.actionHandlers.set(category, handler);
    },
    versionCalls: [],
    versions: {
      capture: (p, o) => {
        ctx.versionCalls.push({
          op: "capture",
          path: p,
          source: o.source,
          phase: o.phase,
          bundle: o.bundle === true,
        });
        return Promise.resolve({ captured: false, reason: "test" });
      },
      moved: (from, to) => {
        ctx.versionCalls.push({ op: "moved", from, to });
        return Promise.resolve();
      },
      changed: (events) => {
        ctx.versionCalls.push({ op: "changed", paths: events.map((e) => e.path) });
      },
    },
    automationEvents: [],
    automation: {
      emit: (triggerId, event) => {
        ctx.automationEvents.push({ triggerId, data: event.data });
      },
    },
    cleanup: () => rm(base, { recursive: true, force: true, maxRetries: 3 }),
    ...overrides,
  };
  return ctx;
}
