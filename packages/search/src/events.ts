import { z } from "zod";

// 통합 검색 API 형식 (SPEC 7.8). gateway가 보내고 웹이 검증한다.
// `GET /api/search/stream?q=` SSE: 소스마다 `results` 다음 `done`, 마지막에 `end`.

export const searchItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** 하이라이트 표시(MARK_START/MARK_END)가 들어 있을 수 있다 */
  snippet: z.string().optional(),
  /** 앱 딥링크 */
  uri: z.string(),
  /** 0~1 */
  score: z.number().optional(),
  updatedAt: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type SearchItem = z.infer<typeof searchItemSchema>;

export const searchResultsEventSchema = z.object({
  source: z.string(),
  items: z.array(searchItemSchema),
});
export type SearchResultsEvent = z.infer<typeof searchResultsEventSchema>;

export const searchDoneEventSchema = z.object({
  source: z.string(),
  tookMs: z.number(),
  /** `index`: 검색 인덱스(Meilisearch), `live`: 모듈이 직접 검색 */
  via: z.enum(["index", "live"]).optional(),
  error: z.string().optional(),
});
export type SearchDoneEvent = z.infer<typeof searchDoneEventSchema>;

export const searchSourceInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  moduleId: z.string(),
  /** 검색 인덱스에 들어가는 소스인가 */
  indexed: z.boolean(),
});
export type SearchSourceInfo = z.infer<typeof searchSourceInfoSchema>;

export const searchStatusSchema = z.object({
  engine: z.object({
    configured: z.boolean(),
    status: z.enum(["ok", "degraded", "down", "disabled"]),
    message: z.string().nullable(),
    docs: z.number().nullable(),
    chunks: z.number().nullable(),
  }),
  sources: z.array(
    searchSourceInfoSchema.extend({
      /** 인덱스에 들어간 문서 수 (search_docs 기준) */
      docs: z.number(),
    }),
  ),
  reindex: z.object({
    running: z.boolean(),
    jobId: z.string().nullable(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    error: z.string().nullable(),
  }),
});
export type SearchStatus = z.infer<typeof searchStatusSchema>;

/** 재인덱싱 진행 (알림 SSE의 `search.reindex` 이벤트) */
export const reindexProgressSchema = z.object({
  jobId: z.string(),
  source: z.string().nullable(),
  phase: z.enum(["running", "done", "failed"]),
  processed: z.number(),
  indexed: z.number(),
  removed: z.number(),
  error: z.string().optional(),
});
export type ReindexProgress = z.infer<typeof reindexProgressSchema>;
