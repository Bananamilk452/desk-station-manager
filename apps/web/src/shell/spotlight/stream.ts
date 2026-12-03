import { searchDoneEventSchema, searchResultsEventSchema, type SearchItem } from "@desk/search";
import { useEffect, useState } from "react";

// 서버 층 (T5.15): 입력을 디바운스한 뒤 `GET /api/search/stream?q=`를 fetch로 읽는다(SSE).
// 새 입력이 오면 이전 요청을 AbortController로 끊는다. 소스별 결과를 도착 순서대로 쌓는다.

export const DEBOUNCE_MS = 160;

export interface SourceResult {
  source: string;
  items: SearchItem[];
  done: boolean;
  error?: string;
  via?: "index" | "live";
  tookMs?: number;
}

export interface StreamState {
  query: string;
  results: SourceResult[];
  /** 모든 소스가 끝났는가 (end 이벤트) */
  finished: boolean;
}

/** SSE 본문 조각을 이벤트로 나눈다. 다 못 읽은 나머지를 돌려준다 */
export function parseSseChunk(
  buffer: string,
  onEvent: (event: string, data: string) => void,
): string {
  const blocks = buffer.replace(/\r\n/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  for (const block of blocks) {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length > 0) onEvent(event, data.join("\n"));
  }
  return rest;
}

export function applyEvent(state: StreamState, event: string, raw: string): StreamState {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return state;
  }
  if (event === "end") return { ...state, finished: true };
  const upsert = (source: string, patch: Partial<SourceResult>) => {
    const cur = state.results.find((r) => r.source === source);
    const next: SourceResult = { source, items: [], done: false, ...cur, ...patch };
    return {
      ...state,
      results:
        cur === undefined
          ? [...state.results, next]
          : state.results.map((r) => (r.source === source ? next : r)),
    };
  };
  if (event === "results") {
    const r = searchResultsEventSchema.safeParse(json);
    return r.success ? upsert(r.data.source, { items: r.data.items }) : state;
  }
  if (event === "done") {
    const d = searchDoneEventSchema.safeParse(json);
    if (!d.success) return state;
    return upsert(d.data.source, {
      done: true,
      tookMs: d.data.tookMs,
      ...(d.data.via === undefined ? {} : { via: d.data.via }),
      ...(d.data.error === undefined ? {} : { error: d.data.error }),
    });
  }
  return state;
}

export function useSearchStream(
  query: string,
  opts: { sources?: string[]; enabled: boolean; limit?: number },
): StreamState {
  const [state, setState] = useState<StreamState>({ query: "", results: [], finished: true });
  const sourcesKey = opts.sources?.join(",") ?? "";
  const limit = opts.limit ?? 5;

  const active = opts.enabled && query.trim() !== "";

  useEffect(() => {
    const q = query.trim();
    if (!opts.enabled || q === "") return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        const params = new URLSearchParams({ q, limit: String(limit) });
        if (sourcesKey !== "") params.set("sources", sourcesKey);
        let current: StreamState = { query: q, results: [], finished: false };
        setState(current);
        try {
          const res = await fetch(`/api/search/stream?${params.toString()}`, {
            credentials: "same-origin",
            headers: { accept: "text/event-stream" },
            signal: ac.signal,
          });
          if (!res.ok || res.body === null) throw new Error(`HTTP ${res.status}`);
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer = parseSseChunk(buffer + value, (event, data) => {
              current = applyEvent(current, event, data);
            });
            if (!ac.signal.aborted) setState(current);
          }
          if (!ac.signal.aborted) setState({ ...current, finished: true });
        } catch {
          if (!ac.signal.aborted) setState({ ...current, finished: true });
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [query, opts.enabled, sourcesKey, limit]);

  // 검색하지 않을 때는 지난 결과를 보이지 않는다
  if (!active) return EMPTY;
  // 디바운스 동안에는 지난 검색어의 결과를 그대로 둔다 (깜빡임 방지)
  return state;
}

const EMPTY: StreamState = { query: "", results: [], finished: true };
