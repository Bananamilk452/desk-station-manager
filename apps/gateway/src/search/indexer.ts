import { createHash } from "node:crypto";
import { and, eq, inArray, schema, sql, type Database } from "@desk/db";
import type { SearchConnectorDef } from "@desk/module-sdk/server";
import {
  docId,
  indexDocSchema,
  type IndexDoc,
  type IndexSource,
  type SearchEngine,
} from "@desk/search";
import type { Logger } from "../logger.ts";

// 인덱서 (T5.6, ADR 027). 커넥터가 만든 문서를 해시로 비교해 바뀐 것만 엔진에 보낸다(멱등).
// 엔진에 먼저 쓰고 성공하면 search_docs를 바꾼다. 중간에 실패하면 작업이 다시 돌고, 결과는 같은 상태로 수렴한다.

const LOAD_BATCH = 100;
const DELETE_BATCH = 1000;

export interface ApplyResult {
  indexed: number;
  removed: number;
  unchanged: number;
  invalid: number;
}

const empty = (): ApplyResult => ({ indexed: 0, removed: 0, unchanged: 0, invalid: 0 });

function add(a: ApplyResult, b: ApplyResult): ApplyResult {
  return {
    indexed: a.indexed + b.indexed,
    removed: a.removed + b.removed,
    unchanged: a.unchanged + b.unchanged,
    invalid: a.invalid + b.invalid,
  };
}

export function hashDoc(d: IndexDoc): string {
  return createHash("sha256")
    .update(JSON.stringify([d.uri, d.title, d.body, d.updatedAt, d.meta]))
    .digest("hex");
}

function unique(xs: string[]): string[] {
  return [...new Set(xs)];
}

export class Indexer {
  readonly #db: Database;
  readonly #engine: SearchEngine;
  readonly #logger: Logger;

  constructor(db: Database, engine: SearchEngine, logger: Logger) {
    this.#db = db;
    this.#engine = engine;
    this.#logger = logger;
  }

  /** 문서들이 바뀌었다: 다시 만들어 넣고, 없어진 것은 지운다 */
  async applyChanged(connector: SearchConnectorDef, externalIds: string[]): Promise<ApplyResult> {
    let total = empty();
    const ids = unique(externalIds.filter((x) => x !== "" && x.length <= 2048));
    for (let i = 0; i < ids.length; i += LOAD_BATCH) {
      total = add(total, await this.#applyBatch(connector, ids.slice(i, i + LOAD_BATCH)));
    }
    return total;
  }

  async #applyBatch(connector: SearchConnectorDef, batch: string[]): Promise<ApplyResult> {
    const source = connector.source;
    const res = empty();
    const wanted = new Set(batch);
    const inputs = await connector.load(batch);
    const docs = new Map<string, IndexDoc>();
    const invalid = new Set<string>();
    for (const input of inputs) {
      if (!wanted.has(input.externalId)) continue;
      const parsed = indexDocSchema.safeParse({
        id: docId(source, input.externalId),
        source,
        uri: input.uri,
        title: input.title,
        body: input.body,
        updatedAt: input.updatedAt,
        meta: input.meta ?? {},
      });
      if (!parsed.success) {
        // 형식이 틀린 문서는 건너뛴다 (지우지 않는다: 일시적 오류일 수 있다)
        invalid.add(input.externalId);
        this.#logger.warn(
          { source, issue: parsed.error.issues[0]?.message },
          "search connector produced an invalid document",
        );
        continue;
      }
      docs.set(input.externalId, parsed.data);
    }
    res.invalid = invalid.size;

    const ids = batch.map((x) => docId(source, x));
    const existing = new Map(
      (
        await this.#db
          .select({ id: schema.searchDocs.id, hash: schema.searchDocs.hash })
          .from(schema.searchDocs)
          .where(inArray(schema.searchDocs.id, ids))
      ).map((r) => [r.id, r.hash]),
    );

    const toIndex: Array<{ doc: IndexDoc; hash: string; externalId: string }> = [];
    for (const [externalId, doc] of docs) {
      const hash = hashDoc(doc);
      if (existing.get(doc.id) === hash) res.unchanged++;
      else toIndex.push({ doc, hash, externalId });
    }
    const missing = batch.filter((x) => !docs.has(x) && !invalid.has(x));
    // 엔진에 없을 수도 있지만(이전 실패) 지우는 것은 해가 없다
    const toDelete = missing.map((x) => docId(source, x));

    if (toIndex.length > 0) {
      await this.#engine.index(toIndex.map((t) => t.doc));
      for (const t of toIndex) {
        const values = {
          id: t.doc.id,
          source,
          externalId: t.externalId,
          hash: t.hash,
          docUpdatedAt: new Date(t.doc.updatedAt),
          indexedAt: new Date(),
        };
        await this.#db
          .insert(schema.searchDocs)
          .values(values)
          .onConflictDoUpdate({ target: schema.searchDocs.id, set: values });
      }
      res.indexed = toIndex.length;
    }
    if (toDelete.length > 0) {
      await this.#engine.delete(toDelete);
      await this.#db.delete(schema.searchDocs).where(inArray(schema.searchDocs.id, toDelete));
      res.removed = toDelete.filter((id) => existing.has(id)).length;
    }
    return res;
  }

  /** externalId가 접두사로 시작하는 문서를 지운다 */
  async removePrefix(source: IndexSource, prefix: string): Promise<number> {
    if (prefix === "") return 0;
    let removed = 0;
    for (;;) {
      const rows = await this.#db
        .select({ id: schema.searchDocs.id })
        .from(schema.searchDocs)
        .where(
          and(
            eq(schema.searchDocs.source, source),
            sql`starts_with(${schema.searchDocs.externalId}, ${prefix})`,
          ),
        )
        .limit(DELETE_BATCH);
      if (rows.length === 0) return removed;
      const ids = rows.map((r) => r.id);
      await this.#engine.delete(ids);
      await this.#db.delete(schema.searchDocs).where(inArray(schema.searchDocs.id, ids));
      removed += ids.length;
    }
  }

  /**
   * 소스 전체를 훑는다: scan의 모든 ID를 applyChanged로 맞추고, scan에 없는 기존 문서를 지운다.
   * `onBatch`는 진행 상황 보고용.
   */
  async resync(
    connector: SearchConnectorDef,
    onBatch?: (r: ApplyResult & { processed: number }) => void,
  ): Promise<ApplyResult & { processed: number }> {
    const seen = new Set<string>();
    let total = empty();
    for await (const batch of connector.scan()) {
      for (const x of batch) seen.add(x);
      total = add(total, await this.applyChanged(connector, batch));
      onBatch?.({ ...total, processed: seen.size });
    }
    const stale: string[] = [];
    const rows = await this.#db
      .select({ id: schema.searchDocs.id, externalId: schema.searchDocs.externalId })
      .from(schema.searchDocs)
      .where(eq(schema.searchDocs.source, connector.source));
    for (const r of rows) if (!seen.has(r.externalId)) stale.push(r.id);
    for (let i = 0; i < stale.length; i += DELETE_BATCH) {
      const part = stale.slice(i, i + DELETE_BATCH);
      await this.#engine.delete(part);
      await this.#db.delete(schema.searchDocs).where(inArray(schema.searchDocs.id, part));
    }
    total.removed += stale.length;
    const out = { ...total, processed: seen.size };
    onBatch?.(out);
    return out;
  }

  /** 소스(없으면 전체)의 인덱스와 상태를 비운다 (재인덱싱 전 복구용) */
  async clear(source?: IndexSource): Promise<void> {
    await this.#engine.clear(source);
    await this.#db
      .delete(schema.searchDocs)
      .where(source === undefined ? undefined : eq(schema.searchDocs.source, source));
  }
}
