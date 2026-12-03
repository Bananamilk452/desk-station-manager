import { z } from "zod";

// Hindsight REST 클라이언트 (T6.49, ADR 032, 036). 엔드포인트 몇 개만 쓰고 응답은 zod로 검증한다(모르는 필드는 통과).
// 에이전트 도구에는 삭제/수정 경로를 주지 않는다 — invalidate/deleteDocument/deleteBank는 사용자 UI(gateway 라우트) 전용이다.

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class MemoryError extends Error {
  override name = "MemoryError";
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

const memoryItem = z
  .object({
    id: z.string(),
    text: z.string(),
    type: z.string().nullish(),
    fact_type: z.string().nullish(),
    context: z.string().nullish(),
    date: z.string().nullish(),
    mentioned_at: z.string().nullish(),
    occurred_start: z.string().nullish(),
    document_id: z.string().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
    tags: z.array(z.string()).nullish(),
    state: z.string().nullish(),
  })
  .loose();
export type HindsightMemory = z.infer<typeof memoryItem>;

const recallResponse = z.object({ results: z.array(memoryItem) }).loose();
const listResponse = z
  .object({ items: z.array(memoryItem), total: z.number(), limit: z.number(), offset: z.number() })
  .loose();
const reflectResponse = z.object({ text: z.string() }).loose();
const retainResponse = z.object({ success: z.boolean() }).loose();
const configResponse = z
  .object({
    config: z.record(z.string(), z.unknown()),
    overrides: z.record(z.string(), z.unknown()).default({}),
  })
  .loose();
const documentsResponse = z
  .object({
    items: z.array(z.object({ id: z.string() }).loose()),
    total: z.number(),
  })
  .loose();

export interface RetainItem {
  content: string;
  documentId: string;
  timestamp: string;
  context: string;
  metadata: Record<string, string>;
  tags: string[];
}

export const MEMORY_DEFENSE = {
  enabled: true,
  rules: [{ on: "sensitive_data", action: "redact" }],
} as const;

export interface HindsightClientOptions {
  baseUrl: string;
  apiKey: () => Promise<string>;
  bank?: string;
  fetchFn?: FetchFn;
}

export class HindsightClient {
  readonly bank: string;
  readonly #base: string;
  readonly #apiKey: () => Promise<string>;
  readonly #fetch: FetchFn;

  constructor(opts: HindsightClientOptions) {
    this.#base = opts.baseUrl.replace(/\/+$/, "");
    this.bank = opts.bank ?? "owner";
    this.#apiKey = opts.apiKey;
    this.#fetch = opts.fetchFn ?? fetch;
  }

  async #req<T>(
    method: string,
    path: string,
    schema: z.ZodType<T> | null,
    body?: unknown,
    timeoutMs = 30_000,
  ): Promise<T | null> {
    let res: Response;
    try {
      res = await this.#fetch(`${this.#base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await this.#apiKey()}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new MemoryError("메모리 서버(Hindsight)에 연결할 수 없습니다", null);
    }
    if (!res.ok) {
      // 응답 본문은 메모리 내용이 섞일 수 있어 메시지에 넣지 않는다
      throw new MemoryError(`메모리 서버 오류 (${res.status})`, res.status);
    }
    if (schema === null) return null;
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new MemoryError("메모리 서버 응답이 JSON이 아닙니다", res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new MemoryError("메모리 서버 응답 형식이 예상과 다릅니다", res.status);
    return parsed.data;
  }

  #bankPath(p = ""): string {
    return `/v1/default/banks/${encodeURIComponent(this.bank)}${p}`;
  }

  async ready(): Promise<boolean> {
    try {
      const res = await this.#fetch(`${this.#base}/health/ready`, {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** bank 초기화 (멱등). Memory Defense redact가 실제로 켜졌는지 확인해 돌려준다 */
  async ensureBank(mission: string): Promise<boolean> {
    await this.#req("PUT", this.#bankPath(), z.unknown(), {
      retain_mission: mission,
      enable_observations: true,
    });
    await this.#req("PATCH", this.#bankPath("/config"), z.unknown(), {
      updates: { memory_defense: MEMORY_DEFENSE },
    });
    const cfg = await this.#req("GET", this.#bankPath("/config"), configResponse);
    const md = z
      .object({
        enabled: z.literal(true),
        rules: z.array(z.object({ on: z.string(), action: z.string() })),
      })
      .safeParse(cfg?.overrides["memory_defense"]);
    return (
      md.success && md.data.rules.some((r) => r.on === "sensitive_data" && r.action === "redact")
    );
  }

  async retain(item: RetainItem): Promise<void> {
    await this.#req(
      "POST",
      this.#bankPath("/memories"),
      retainResponse,
      {
        async: false,
        items: [
          {
            content: item.content,
            document_id: item.documentId,
            timestamp: item.timestamp,
            context: item.context,
            metadata: item.metadata,
            tags: item.tags,
          },
        ],
      },
      300_000,
    );
  }

  async recall(query: string, maxTokens: number): Promise<HindsightMemory[]> {
    const r = await this.#req(
      "POST",
      this.#bankPath("/memories/recall"),
      recallResponse,
      { query, max_tokens: maxTokens, budget: "mid" },
      60_000,
    );
    return r?.results ?? [];
  }

  async reflect(query: string): Promise<string> {
    const r = await this.#req(
      "POST",
      this.#bankPath("/reflect"),
      reflectResponse,
      { query, budget: "low", max_tokens: 1024 },
      180_000,
    );
    return r?.text ?? "";
  }

  async list(opts: { limit: number; offset: number; q?: string; documentId?: string }): Promise<{
    items: HindsightMemory[];
    total: number;
  }> {
    const qs = new URLSearchParams({ limit: String(opts.limit), offset: String(opts.offset) });
    if (opts.q !== undefined && opts.q !== "") qs.set("q", opts.q);
    if (opts.documentId !== undefined) qs.set("document_id", opts.documentId);
    const r = await this.#req(
      "GET",
      this.#bankPath(`/memories/list?${qs.toString()}`),
      listResponse,
    );
    return { items: r?.items ?? [], total: r?.total ?? 0 };
  }

  async documents(
    limit: number,
    offset: number,
  ): Promise<{ items: Array<{ id: string }>; total: number }> {
    const r = await this.#req(
      "GET",
      this.#bankPath(`/documents?limit=${limit}&offset=${offset}`),
      documentsResponse,
    );
    return { items: r?.items ?? [], total: r?.total ?? 0 };
  }

  // ── 사용자 UI 전용 (에이전트 도구에 주지 않는다) ──

  async invalidate(memoryId: string, reason: string): Promise<void> {
    await this.#req("PATCH", this.#bankPath(`/memories/${encodeURIComponent(memoryId)}`), null, {
      state: "invalidated",
      reason,
    });
  }

  async deleteDocument(documentId: string): Promise<void> {
    await this.#req("DELETE", this.#bankPath(`/documents/${encodeURIComponent(documentId)}`), null);
  }

  async deleteBank(): Promise<void> {
    await this.#req("DELETE", this.#bankPath(), null);
  }
}
