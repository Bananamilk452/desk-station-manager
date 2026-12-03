import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * 검색 인덱싱 상태 (T5.1, ADR 027). 검색 인덱스 자체는 Meilisearch에 있고, 여기에는 어떤 문서를 어떤 내용(해시)으로
 * 넣었는지만 둔다. 같은 해시면 다시 보내지 않는다(멱등). 인덱스가 어긋나면 지우고 전체 재인덱싱한다.
 */
export const searchDocs = pgTable(
  "search_docs",
  {
    /** `${source}:${externalId}` */
    id: text("id").primaryKey(),
    source: text("source").notNull(),
    externalId: text("external_id").notNull(),
    /** 인덱스에 넣은 문서 내용의 SHA-256 */
    hash: text("hash").notNull(),
    chunks: integer("chunks").notNull().default(0),
    docUpdatedAt: timestamp("doc_updated_at", { withTimezone: true }),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("search_docs_source_idx").on(t.source, t.externalId)],
);
