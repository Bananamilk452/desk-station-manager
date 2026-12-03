import { parseIcs } from "../ical.ts";
import type { CalEvent } from "../model.ts";
import { ProviderError, type CalendarProvider, type RemoteCalendar } from "./types.ts";

// ICS 구독 provider (T3.19): URL 폴링, 읽기 전용. ETag/Last-Modified로 바뀌지 않았으면 다시 받지 않는다.

const MAX_BYTES = 10 * 1024 * 1024;

export class IcsProvider implements CalendarProvider {
  readonly #url: string;
  readonly #name: string;
  readonly #tz: () => Promise<string>;
  readonly #fetch: typeof fetch;

  constructor(
    url: string,
    name: string,
    timezone: () => Promise<string>,
    fetchFn: typeof fetch = fetch,
  ) {
    this.#url = url;
    this.#name = name;
    this.#tz = timezone;
    this.#fetch = fetchFn;
  }

  discover = (): Promise<RemoteCalendar[]> =>
    Promise.resolve([
      {
        remoteId: this.#url,
        name: this.#name,
        color: null,
        readOnly: true,
        tz: null,
        defaultReminders: [],
      },
    ]);

  sync: CalendarProvider["sync"] = async (_cal, state, known) => {
    const headers: Record<string, string> = { accept: "text/calendar, */*;q=0.5" };
    if (state?.etag != null) headers["if-none-match"] = state.etag;
    if (state?.lastModified != null) headers["if-modified-since"] = state.lastModified;
    let res: Response;
    try {
      res = await this.#fetch(this.#url, {
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new ProviderError(
        0,
        `구독 주소에 연결하지 못했습니다: ${err instanceof Error ? err.message : ""}`,
      );
    }
    if (res.status === 304) return null;
    if (!res.ok) throw new ProviderError(res.status, `구독 주소 응답 ${res.status}`);
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > MAX_BYTES) throw new ProviderError(413, "구독 파일이 너무 큽니다 (10MB 초과)");
    const text = await res.text();
    if (text.length > MAX_BYTES)
      throw new ProviderError(413, "구독 파일이 너무 큽니다 (10MB 초과)");
    if (!text.includes("BEGIN:VCALENDAR"))
      throw new ProviderError(415, "iCalendar 형식이 아닙니다");
    const tz = await this.#tz();
    const upserts: CalEvent[] = parseIcs(text, tz).map((p) => ({
      ...p,
      remoteId: p.uid,
      etag: null,
      raw: null,
    }));
    const ids = new Set(upserts.map((e) => e.uid));
    return {
      full: true,
      upserts,
      removed: known.filter((e) => !ids.has(e.uid)).map((e) => e.uid),
      state: {
        ctag: null,
        syncToken: null,
        etag: res.headers.get("etag"),
        lastModified: res.headers.get("last-modified"),
      },
    };
  };

  create = () => Promise.reject(new ProviderError(403, "구독 캘린더는 읽기 전용입니다"));
  updateSeries = () => Promise.reject(new ProviderError(403, "구독 캘린더는 읽기 전용입니다"));
  updateOccurrence = () => Promise.reject(new ProviderError(403, "구독 캘린더는 읽기 전용입니다"));
  remove = () => Promise.reject(new ProviderError(403, "구독 캘린더는 읽기 전용입니다"));
}
