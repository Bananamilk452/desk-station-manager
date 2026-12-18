import type { IndexDoc, IndexSource } from "./doc.ts";

// 검색 엔진 추상화 (SPEC 7.7, ADR 002). 기본 구현은 Meilisearch(./meili.ts).
// 한국어 품질이 부족하면 bigram + Postgres tsvector 엔진을 같은 인터페이스로 붙인다 (T5.5, 기본은 구현하지 않음).

export interface EngineHit {
  id: string;
  source: IndexSource;
  uri: string;
  title: string;
  snippet: string;
  /** 0~1 */
  score: number;
  updatedAt: string;
  meta: Record<string, unknown>;
}

export interface ChunkHit {
  docId: string;
  source: IndexSource;
  uri: string;
  title: string;
  text: string;
  /** 문서 안 청크 순번 (0부터) */
  n: number;
  score: number;
  /** 문서 수정 시각과 메타데이터 (T15.13). 그 전에 색인한 청크에는 없다 */
  updatedAt?: string;
  meta?: Record<string, unknown>;
}

export interface EngineQuery {
  q: string;
  sources?: IndexSource[];
  limit: number;
  signal?: AbortSignal;
}

export interface EngineHealth {
  ok: boolean;
  message?: string;
}

export interface SearchEngine {
  readonly name: string;
  /** 인덱스와 설정을 맞춘다 (멱등) */
  setup: () => Promise<void>;
  /** 문서를 넣거나 바꾼다. 긴 본문은 청크 인덱스에도 넣는다 */
  index: (docs: IndexDoc[]) => Promise<void>;
  delete: (ids: string[]) => Promise<void>;
  search: (q: EngineQuery) => Promise<EngineHit[]>;
  /** RAG 컨텍스트용 청크 검색 (6단계 에이전트) */
  searchChunks: (q: EngineQuery) => Promise<ChunkHit[]>;
  /** 소스의 문서를 모두 지운다 (없으면 전체) */
  clear: (source?: IndexSource) => Promise<void>;
  health: () => Promise<EngineHealth>;
  stats: () => Promise<{ docs: number; chunks: number }>;
}
