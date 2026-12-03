import { randomUUID } from "node:crypto";
import { count, schema, type Database } from "@desk/db";
import type { HealthStatus } from "@desk/module-sdk";
import type { ModuleSearch, SearchSourceDef } from "@desk/module-sdk/server";
import {
  indexSourceSchema,
  INDEX_SOURCES,
  normalizeQuery,
  type ChunkHit,
  type IndexSource,
  type ReindexProgress,
  type SearchEngine,
  type SearchItem,
  type SearchSourceInfo,
  type SearchStatus,
} from "@desk/search";
import { z } from "zod";
import type { JobRunner } from "../jobs/queue.ts";
import type { Logger } from "../logger.ts";
import type { NotificationBus } from "../notifications/bus.ts";
import { Indexer, type ApplyResult } from "./indexer.ts";

// 통합 검색 서비스 (SPEC 7.7, T5.1~T5.12, ADR 027).
// - 모듈의 변경 알림(ctx.search) → 작업 큐(search.index) → 인덱서 → 엔진
// - 검색: 커넥터가 있는 소스는 엔진에서, 없거나 엔진을 못 쓰면 모듈의 search()로

export const INDEX_JOB = "search.index";
export const REINDEX_JOB = "search.reindex";
export const RECONCILE_JOB = "search.reconcile";

const CHANGED_PER_JOB = 500;
const SETUP_RETRY_MS = 10_000;

export type RegisteredSource = SearchSourceDef & { moduleId: string };

const indexJobSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("changed"),
    source: indexSourceSchema,
    ids: z.array(z.string().max(2048)).max(CHANGED_PER_JOB),
  }),
  z.object({
    op: z.literal("prefix"),
    source: indexSourceSchema,
    prefix: z.string().min(1).max(2048),
  }),
  z.object({ op: z.literal("resync"), source: indexSourceSchema }),
]);

const reindexJobSchema = z.object({
  jobId: z.string(),
  source: indexSourceSchema.nullable(),
  /** true면 인덱스를 비우고 다시 만든다 (손상/불일치 복구) */
  force: z.boolean(),
});

export interface SearchServiceDeps {
  db: Database;
  logger: Logger;
  jobs: JobRunner;
  bus: NotificationBus;
  engine: SearchEngine | null;
  sources: () => RegisteredSource[];
}

export interface SourceSearchResult {
  items: SearchItem[];
  via: "index" | "live";
}

export interface SearchService {
  readonly configured: boolean;
  moduleApi: () => ModuleSearch;
  /** 작업 등록과 엔진 준비. 엔진이 늦게 떠도 기동을 막지 않는다 */
  start: () => Promise<void>;
  /** 첫 엔진 준비 시도가 끝날 때 (테스트용) */
  settled: () => Promise<void>;
  stop: () => void;
  sources: () => SearchSourceInfo[];
  searchSource: (
    sourceId: string,
    q: string,
    opts: { limit: number; signal: AbortSignal },
  ) => Promise<SourceSearchResult>;
  chunks: (q: string, opts: { limit: number; sources?: IndexSource[] }) => Promise<ChunkHit[]>;
  reindex: (opts: { source?: IndexSource; force?: boolean }) => Promise<{ jobId: string }>;
  status: () => Promise<SearchStatus>;
  health: () => Promise<HealthStatus>;
  /** /api/health 용 */
  check: () => Promise<boolean>;
}

function liveLinkOk(link: string): boolean {
  return /^\/app\/[a-z][a-z0-9-]{1,31}(\?.*)?$/.test(link);
}

export function createSearchService(deps: SearchServiceDeps): SearchService {
  const { db, logger, jobs, engine } = deps;
  const indexer = engine === null ? null : new Indexer(db, engine, logger);
  let ready = false;
  let lastError: string | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let stopped = false;
  let firstSetup: Promise<void> = Promise.resolve();
  const reindexState: SearchStatus["reindex"] = {
    running: false,
    jobId: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };

  const connectorFor = (source: IndexSource) =>
    deps.sources().find((s) => s.connector?.source === source)?.connector ?? null;

  const enqueue = async (data: z.infer<typeof indexJobSchema>, singletonKey?: string) => {
    if (engine === null) return;
    await jobs.enqueue(INDEX_JOB, data, singletonKey === undefined ? {} : { singletonKey });
  };

  const moduleApi: ModuleSearch = {
    changed: async (source, externalIds) => {
      if (engine === null || connectorFor(source) === null) return;
      const ids = [...new Set(externalIds)];
      for (let i = 0; i < ids.length; i += CHANGED_PER_JOB) {
        await enqueue({ op: "changed", source, ids: ids.slice(i, i + CHANGED_PER_JOB) });
      }
    },
    removePrefix: async (source, prefix) => {
      if (prefix === "") return;
      await enqueue({ op: "prefix", source, prefix });
    },
    resync: async (source) => {
      if (connectorFor(source) === null) return;
      await enqueue({ op: "resync", source }, `search.resync:${source}`);
    },
  };

  const publish = (p: ReindexProgress) =>
    deps.bus.broadcast({ event: "module", data: { moduleId: "search", type: "reindex", data: p } });

  const runIndexJob = async (raw: unknown) => {
    if (indexer === null || !ready) throw new Error("검색 엔진이 준비되지 않았습니다");
    const job = indexJobSchema.parse(raw);
    if (job.op === "prefix") {
      await indexer.removePrefix(job.source, job.prefix);
      return;
    }
    const connector = connectorFor(job.source);
    if (connector === null) return;
    if (job.op === "changed") await indexer.applyChanged(connector, job.ids);
    else await indexer.resync(connector);
  };

  const runReindex = async (raw: unknown) => {
    if (indexer === null || engine === null) return;
    const job = reindexJobSchema.parse(raw);
    Object.assign(reindexState, {
      running: true,
      jobId: job.jobId,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    });
    const targets = deps
      .sources()
      .flatMap((s) => (s.connector === undefined ? [] : [s.connector]))
      .filter((c) => job.source === null || c.source === job.source);
    let total: ApplyResult & { processed: number } = {
      indexed: 0,
      removed: 0,
      unchanged: 0,
      invalid: 0,
      processed: 0,
    };
    const report = (phase: ReindexProgress["phase"], cur = total, error?: string) =>
      publish({
        jobId: job.jobId,
        source: job.source,
        phase,
        processed: cur.processed,
        indexed: cur.indexed,
        removed: cur.removed,
        ...(error === undefined ? {} : { error }),
      });
    try {
      await engine.setup();
      ready = true;
      if (job.force) await indexer.clear(job.source ?? undefined);
      for (const c of targets) {
        const base = total;
        const r = await indexer.resync(c, (p) =>
          report("running", {
            indexed: base.indexed + p.indexed,
            removed: base.removed + p.removed,
            unchanged: base.unchanged + p.unchanged,
            invalid: base.invalid + p.invalid,
            processed: base.processed + p.processed,
          }),
        );
        total = {
          indexed: total.indexed + r.indexed,
          removed: total.removed + r.removed,
          unchanged: total.unchanged + r.unchanged,
          invalid: total.invalid + r.invalid,
          processed: total.processed + r.processed,
        };
      }
      reindexState.finishedAt = new Date().toISOString();
      report("done");
      logger.info({ ...total, source: job.source, force: job.force }, "search reindex finished");
    } catch (err) {
      const message = err instanceof Error ? err.message : "재인덱싱 실패";
      reindexState.error = message;
      reindexState.finishedAt = new Date().toISOString();
      report("failed", total, message);
      logger.error({ err: message }, "search reindex failed");
    } finally {
      reindexState.running = false;
    }
  };

  const reindex: SearchService["reindex"] = async (opts) => {
    const jobId = randomUUID();
    if (engine === null) throw new Error("검색 엔진이 설정되지 않았습니다");
    await jobs.enqueue(
      REINDEX_JOB,
      { jobId, source: opts.source ?? null, force: opts.force ?? false },
      { singletonKey: `search.reindex:${opts.source ?? "all"}` },
    );
    return { jobId };
  };

  /** 엔진 설정을 맞춘다. 실패하면 잠시 뒤 다시 한다. 처음 성공하면 인덱스가 비었을 때 전체 색인을 건다 */
  const setupEngine = async (): Promise<void> => {
    if (engine === null || stopped) return;
    try {
      await engine.setup();
      ready = true;
      lastError = null;
      const [row] = await db.select({ n: count() }).from(schema.searchDocs);
      if ((row?.n ?? 0) === 0) {
        await reindex({});
      } else {
        // 엔진이 없던 동안 놓친 변경을 맞춘다 (해시가 같으면 다시 보내지 않는다)
        for (const s of INDEX_SOURCES) await moduleApi.resync(s);
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logger.warn({ err: lastError }, "search engine not ready; retrying");
      retryTimer = setTimeout(() => void setupEngine(), SETUP_RETRY_MS);
      retryTimer.unref();
    }
  };

  return {
    configured: engine !== null,
    moduleApi: () => moduleApi,
    start: async () => {
      if (engine === null) return;
      await jobs.register(INDEX_JOB, runIndexJob);
      await jobs.register(REINDEX_JOB, runReindex);
      await jobs.register(RECONCILE_JOB, async () => {
        for (const s of INDEX_SOURCES) await moduleApi.resync(s);
      });
      // 매일 새벽: 놓친 변경(계정 삭제 등)을 정리한다
      await jobs.schedule(RECONCILE_JOB, "41 4 * * *");
      firstSetup = setupEngine();
    },
    settled: () => firstSetup,
    stop: () => {
      stopped = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    },
    sources: () =>
      deps.sources().map((s) => ({
        id: s.id,
        name: s.name,
        moduleId: s.moduleId,
        indexed: s.connector !== undefined && engine !== null,
      })),
    searchSource: async (sourceId, q, opts) => {
      const def = deps.sources().find((s) => s.id === sourceId);
      if (def === undefined) return { items: [], via: "live" };
      const query = normalizeQuery(q);
      if (query === "") return { items: [], via: "live" };
      if (def.connector !== undefined && engine !== null && ready) {
        try {
          const hits = await engine.search({
            q: query,
            sources: [def.connector.source],
            limit: opts.limit,
            signal: opts.signal,
          });
          return {
            via: "index",
            items: hits.map((h) => ({
              id: h.id,
              title: h.title,
              snippet: h.snippet,
              uri: h.uri,
              score: h.score,
              updatedAt: h.updatedAt,
              meta: h.meta,
            })),
          };
        } catch (err) {
          if (opts.signal.aborted || def.search === undefined) throw err;
          logger.warn({ source: sourceId, err: String(err) }, "index search failed; using live");
        }
      }
      if (def.search === undefined) return { items: [], via: "index" };
      const res = await def.search(query, opts);
      return {
        via: "live",
        items: res
          .filter((r) => liveLinkOk(r.link))
          .slice(0, opts.limit)
          .map((r) => ({
            id: r.id,
            title: r.title,
            uri: r.link,
            ...(r.snippet === undefined ? {} : { snippet: r.snippet }),
            ...(r.score === undefined ? {} : { score: r.score }),
            ...(r.meta === undefined ? {} : { meta: r.meta }),
          })),
      };
    },
    chunks: async (q, opts) => {
      if (engine === null || !ready) return [];
      return engine.searchChunks({
        q,
        limit: opts.limit,
        ...(opts.sources === undefined ? {} : { sources: opts.sources }),
      });
    },
    reindex,
    status: async () => {
      const counts = new Map(
        (
          await db
            .select({ source: schema.searchDocs.source, n: count() })
            .from(schema.searchDocs)
            .groupBy(schema.searchDocs.source)
        ).map((r) => [r.source, r.n]),
      );
      let engineStatus: SearchStatus["engine"] = {
        configured: false,
        status: "disabled",
        message: null,
        docs: null,
        chunks: null,
      };
      if (engine !== null) {
        const h = await engine.health();
        const stats = h.ok ? await engine.stats().catch(() => null) : null;
        engineStatus = {
          configured: true,
          status: h.ok ? (ready ? "ok" : "degraded") : "down",
          message: h.ok ? (ready ? null : lastError) : (h.message ?? lastError),
          docs: stats?.docs ?? null,
          chunks: stats?.chunks ?? null,
        };
      }
      return {
        engine: engineStatus,
        sources: deps.sources().map((s) => ({
          id: s.id,
          name: s.name,
          moduleId: s.moduleId,
          indexed: s.connector !== undefined && engine !== null,
          docs: s.connector === undefined ? 0 : (counts.get(s.connector.source) ?? 0),
        })),
        reindex: { ...reindexState },
      };
    },
    health: async () => {
      if (engine === null)
        return { status: "degraded", message: "검색 엔진이 설정되지 않았습니다" };
      const h = await engine.health();
      if (!h.ok)
        return { status: "down", message: h.message ?? "Meilisearch에 연결할 수 없습니다" };
      return ready ? { status: "ok" } : { status: "degraded", message: lastError ?? "준비 중" };
    },
    check: async () => engine !== null && (await engine.health()).ok,
  };
}
