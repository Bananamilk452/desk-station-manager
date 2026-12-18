import { createHash } from "node:crypto";
import { z } from "zod";
import { chosungCompact } from "./chosung.ts";
import { CHUNK_THRESHOLD, splitChunks } from "./chunk.ts";
import { indexSourceSchema, type IndexDoc, type IndexSource } from "./doc.ts";
import type { ChunkHit, EngineHealth, EngineHit, EngineQuery, SearchEngine } from "./engine.ts";
import {
  classifyQuery,
  MARK_END,
  MARK_START,
  markFirst,
  normalizeQuery,
  quoteFilter,
  stripControl,
} from "./query.ts";

// Meilisearch 엔진 (T5.3, ADR 026). 공식 JS 클라이언트 대신 fetch + zod로 필요한 API만 쓴다
// (응답을 모두 검증하고 의존성을 늘리지 않으려고).
// 인덱스 두 개: `docs`(문서, 검색 필드 가중치 제목 > 본문, 최신성 정렬)와 `chunks`(긴 본문 청크, RAG용).

export interface MeiliEngineOptions {
  url: string;
  apiKey: string;
  /** 인덱스 이름 접두사 (테스트 격리용) */
  prefix?: string;
  fetch?: typeof fetch;
  /** 요청 하나의 제한 시간 */
  timeoutMs?: number;
  /** 색인 작업 완료를 기다리는 최대 시간 */
  taskTimeoutMs?: number;
}

/** 문서 인덱스에 넣는 본문 길이 (스니펫용). 전문은 청크 인덱스에 들어간다 */
const DOC_BODY_CHARS = 20_000;

export class MeiliError extends Error {
  override name = "MeiliError";
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const errorSchema = z.object({ message: z.string(), code: z.string() });
const enqueuedSchema = z.object({ taskUid: z.number() });
const taskSchema = z.object({
  uid: z.number(),
  status: z.enum(["enqueued", "processing", "succeeded", "failed", "canceled"]),
  error: z.object({ message: z.string(), code: z.string() }).nullable().optional(),
});
// Meilisearch가 붙이는 `_rankingScore`/`_formatted`는 이름을 바꿔 쓴다
const docHitSchema = z
  .object({
    id: z.string(),
    source: indexSourceSchema,
    uri: z.string(),
    title: z.string(),
    updatedAt: z.string(),
    meta: z.record(z.string(), z.unknown()).optional(),
    _rankingScore: z.number().optional(),
    _formatted: z.object({ title: z.string().optional(), body: z.string().optional() }).optional(),
  })
  .transform(({ _rankingScore, _formatted, ...rest }) => ({
    ...rest,
    ranking: _rankingScore ?? 0,
    formatted: _formatted ?? {},
  }));
const chunkHitSchema = z
  .object({
    docId: z.string(),
    source: indexSourceSchema,
    uri: z.string(),
    title: z.string(),
    text: z.string(),
    n: z.number(),
    // T15.13에서 추가. 그 전에 색인한 청크에는 없다
    updatedAt: z.string().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    _rankingScore: z.number().optional(),
  })
  .transform(({ _rankingScore, ...rest }) => ({ ...rest, ranking: _rankingScore ?? 0 }));
const multiSearchSchema = z.object({
  results: z.array(z.object({ hits: z.array(z.unknown()) })),
});
const statsSchema = z.object({ numberOfDocuments: z.number() });

/** Meilisearch 문서 ID는 영숫자/-/_만 된다. 문서 ID(`file:/a b.txt`)를 해시로 바꾼다 */
export function meiliKey(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

function inList(field: string, values: string[]): string {
  return `${field} IN [${values.map(quoteFilter).join(", ")}]`;
}

function sourceFilter(sources: IndexSource[] | undefined): string | null {
  return sources === undefined || sources.length === 0 ? null : inList("source", sources);
}

function and(...parts: Array<string | null>): string | undefined {
  const xs = parts.filter((p): p is string => p !== null);
  return xs.length === 0 ? undefined : xs.map((x) => `(${x})`).join(" AND ");
}

function chunked<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export class MeiliEngine implements SearchEngine {
  readonly name = "meilisearch";
  readonly #url: string;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #taskTimeoutMs: number;
  readonly docsIndex: string;
  readonly chunksIndex: string;
  /** CONTAINS 필터(실험 기능)를 켤 수 있었는가. 못 켜면 부분 일치 보완 없이 동작한다 */
  #contains = true;

  constructor(opts: MeiliEngineOptions) {
    this.#url = opts.url.replace(/\/+$/, "");
    this.#key = opts.apiKey;
    this.#fetch = opts.fetch ?? fetch;
    this.#timeoutMs = opts.timeoutMs ?? 10_000;
    this.#taskTimeoutMs = opts.taskTimeoutMs ?? 60_000;
    const prefix = opts.prefix ?? "";
    this.docsIndex = `${prefix}docs`;
    this.chunksIndex = `${prefix}chunks`;
  }

  get containsFilter(): boolean {
    return this.#contains;
  }

  async #call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    let res: Response;
    try {
      res = await this.#fetch(`${this.#url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#key}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      });
    } catch (err) {
      if (signal?.aborted === true) throw err;
      throw new MeiliError(0, "unreachable", "Meilisearch에 연결할 수 없습니다");
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) {
      const e = errorSchema.safeParse(json);
      throw new MeiliError(
        res.status,
        e.success ? e.data.code : "http_error",
        e.success ? e.data.message.slice(0, 300) : `Meilisearch 오류 (${res.status})`,
      );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new MeiliError(res.status, "bad_response", "응답 형식이 다릅니다");
    return parsed.data;
  }

  async #wait(taskUid: number): Promise<void> {
    const deadline = Date.now() + this.#taskTimeoutMs;
    let delay = 20;
    for (;;) {
      const t = await this.#call("GET", `/tasks/${taskUid}`, taskSchema);
      if (t.status === "succeeded") return;
      if (t.status === "failed" || t.status === "canceled") {
        throw new MeiliError(0, t.error?.code ?? t.status, t.error?.message ?? t.status);
      }
      if (Date.now() > deadline) throw new MeiliError(0, "task_timeout", "색인 작업이 늦어집니다");
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 250);
    }
  }

  async #task(method: string, path: string, body?: unknown): Promise<void> {
    const { taskUid } = await this.#call(method, path, enqueuedSchema, body);
    await this.#wait(taskUid);
  }

  async setup(): Promise<void> {
    try {
      await this.#call("PATCH", "/experimental-features", z.unknown(), { containsFilter: true });
      this.#contains = true;
    } catch {
      this.#contains = false;
    }
    for (const uid of [this.docsIndex, this.chunksIndex]) {
      try {
        await this.#task("POST", "/indexes", { uid, primaryKey: "key" });
      } catch (err) {
        if (!(err instanceof MeiliError) || err.code !== "index_already_exists") throw err;
      }
    }
    await this.#task("PATCH", `/indexes/${this.docsIndex}/settings`, {
      // 검색 필드 가중치: 제목 > 본문 (attribute 랭킹 규칙이 순서를 쓴다)
      searchableAttributes: ["title", "body"],
      // `title`/`chosung`은 짧은 한국어/초성 검색어의 부분 일치(CONTAINS) 보완에 쓴다 (T5.4, T5.9)
      filterableAttributes: ["source", "title", "chosung", "updatedAtTs"],
      sortableAttributes: ["updatedAtTs"],
      // 관련도가 같으면 최신 문서가 먼저 (최신성 정렬)
      rankingRules: [
        "words",
        "typo",
        "proximity",
        "attribute",
        "sort",
        "exactness",
        "updatedAtTs:desc",
      ],
    });
    await this.#task("PATCH", `/indexes/${this.chunksIndex}/settings`, {
      searchableAttributes: ["title", "text"],
      filterableAttributes: ["source", "docId"],
      sortableAttributes: ["updatedAtTs"],
      rankingRules: [
        "words",
        "typo",
        "proximity",
        "attribute",
        "sort",
        "exactness",
        "updatedAtTs:desc",
      ],
    });
  }

  async index(docs: IndexDoc[]): Promise<void> {
    if (docs.length === 0) return;
    const rows = docs.map((d) => {
      const title = stripControl(d.title);
      const body = stripControl(d.body);
      return {
        doc: {
          key: meiliKey(d.id),
          id: d.id,
          source: d.source,
          uri: d.uri,
          title,
          body: body.slice(0, DOC_BODY_CHARS),
          chosung: chosungCompact(title),
          updatedAt: d.updatedAt,
          updatedAtTs: Date.parse(d.updatedAt) || 0,
          meta: d.meta,
        },
        chunks:
          body.length > CHUNK_THRESHOLD
            ? splitChunks(body).map((text, n) => ({
                key: meiliKey(`${d.id}#${n}`),
                docId: d.id,
                source: d.source,
                uri: d.uri,
                title,
                text,
                n,
                updatedAt: d.updatedAt,
                updatedAtTs: Date.parse(d.updatedAt) || 0,
                meta: d.meta,
              }))
            : [],
      };
    });
    await this.#task(
      "POST",
      `/indexes/${this.docsIndex}/documents`,
      rows.map((r) => r.doc),
    );
    await this.#deleteChunks(docs.map((d) => d.id));
    const chunks = rows.flatMap((r) => r.chunks);
    for (const part of chunked(chunks, 1000)) {
      await this.#task("POST", `/indexes/${this.chunksIndex}/documents`, part);
    }
  }

  async #deleteChunks(ids: string[]): Promise<void> {
    for (const part of chunked(ids, 100)) {
      await this.#task("POST", `/indexes/${this.chunksIndex}/documents/delete`, {
        filter: inList("docId", part),
      });
    }
  }

  async delete(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    for (const part of chunked(ids, 1000)) {
      await this.#task(
        "POST",
        `/indexes/${this.docsIndex}/documents/delete-batch`,
        part.map(meiliKey),
      );
    }
    await this.#deleteChunks(ids);
  }

  async clear(source?: IndexSource): Promise<void> {
    for (const uid of [this.docsIndex, this.chunksIndex]) {
      if (source === undefined) await this.#task("DELETE", `/indexes/${uid}/documents`);
      else
        await this.#task("POST", `/indexes/${uid}/documents/delete`, {
          filter: `source = ${quoteFilter(source)}`,
        });
    }
  }

  async search(query: EngineQuery): Promise<EngineHit[]> {
    const q = normalizeQuery(query.q);
    const kind = classifyQuery(q);
    if (kind === "empty") return [];
    const src = sourceFilter(query.sources);
    const base = {
      indexUid: this.docsIndex,
      limit: query.limit,
      showRankingScore: true,
      attributesToRetrieve: ["id", "source", "uri", "title", "updatedAt", "meta"],
      attributesToCrop: ["body"],
      cropLength: 24,
      cropMarker: "…",
      attributesToHighlight: ["title", "body"],
      highlightPreTag: MARK_START,
      highlightPostTag: MARK_END,
    };
    const queries: Array<Record<string, unknown>> = [];
    if (kind === "chosung") {
      if (!this.#contains) return [];
      queries.push({
        ...base,
        q: "",
        filter: and(src, `chosung CONTAINS ${quoteFilter(q.replace(/\s+/g, ""))}`),
        sort: ["updatedAtTs:desc"],
      });
    } else {
      // 모든 낱말이 맞는 문서만 (기본 `last`는 뒤 낱말부터 빼며 찾아서, 한국어 문장 입력에 엉뚱한 결과가 섞인다)
      queries.push({
        ...base,
        q,
        matchingStrategy: "all",
        ...(src === null ? {} : { filter: src }),
      });
      // 합성어 안쪽 부분(`찌개` ⊂ `김치찌개`)은 형태소 검색에 안 걸린다. 제목 부분 일치로 보완 (T5.4)
      if (kind === "short-hangul" && this.#contains) {
        queries.push({
          ...base,
          q: "",
          filter: and(src, `title CONTAINS ${quoteFilter(q)}`),
          sort: ["updatedAtTs:desc"],
        });
      }
    }
    const res = await this.#call(
      "POST",
      "/multi-search",
      multiSearchSchema,
      { queries },
      query.signal,
    );
    const seen = new Set<string>();
    const out: EngineHit[] = [];
    res.results.forEach((r, qi) => {
      for (const raw of r.hits) {
        const h = docHitSchema.safeParse(raw);
        if (!h.success || seen.has(h.data.id)) continue;
        seen.add(h.data.id);
        const filterOnly = kind === "chosung" || qi > 0;
        const ranking = h.data.ranking;
        out.push({
          id: h.data.id,
          source: h.data.source,
          uri: h.data.uri,
          title:
            kind === "chosung"
              ? h.data.title
              : filterOnly
                ? markFirst(h.data.title, q)
                : (h.data.formatted.title ?? h.data.title),
          snippet: h.data.formatted.body ?? "",
          // 필터로만 찾은 결과(부분 일치/초성)는 형태소 일치보다 아래에 둔다
          score: filterOnly ? Math.min(0.5, 0.3 + ranking * 0.2) : ranking,
          updatedAt: h.data.updatedAt,
          meta: h.data.meta ?? {},
        });
      }
    });
    return out.slice(0, query.limit);
  }

  async searchChunks(query: EngineQuery): Promise<ChunkHit[]> {
    const q = normalizeQuery(query.q);
    if (q === "") return [];
    const src = sourceFilter(query.sources);
    const res = await this.#call(
      "POST",
      "/multi-search",
      multiSearchSchema,
      {
        queries: [
          {
            indexUid: this.chunksIndex,
            q,
            limit: query.limit,
            showRankingScore: true,
            ...(src === null ? {} : { filter: src }),
          },
        ],
      },
      query.signal,
    );
    const out: ChunkHit[] = [];
    for (const raw of res.results[0]?.hits ?? []) {
      const h = chunkHitSchema.safeParse(raw);
      if (!h.success) continue;
      out.push({
        docId: h.data.docId,
        source: h.data.source,
        uri: h.data.uri,
        title: h.data.title,
        text: h.data.text,
        n: h.data.n,
        score: h.data.ranking,
        ...(h.data.updatedAt === undefined ? {} : { updatedAt: h.data.updatedAt }),
        ...(h.data.meta === undefined ? {} : { meta: h.data.meta }),
      });
    }
    return out;
  }

  async health(): Promise<EngineHealth> {
    try {
      await this.#call("GET", "/health", z.object({ status: z.string() }));
      // 키가 맞는지도 확인한다 (/health는 인증이 필요 없다)
      await this.#call("GET", "/version", z.unknown());
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "health check failed" };
    }
  }

  async stats(): Promise<{ docs: number; chunks: number }> {
    const [d, c] = await Promise.all([
      this.#call("GET", `/indexes/${this.docsIndex}/stats`, statsSchema),
      this.#call("GET", `/indexes/${this.chunksIndex}/stats`, statsSchema),
    ]);
    return { docs: d.numberOfDocuments, chunks: c.numberOfDocuments };
  }

  /** 테스트 정리용: 두 인덱스를 지운다 */
  async dropIndexes(): Promise<void> {
    for (const uid of [this.docsIndex, this.chunksIndex]) {
      try {
        await this.#task("DELETE", `/indexes/${uid}`);
      } catch {
        // 없으면 무시
      }
    }
  }
}
