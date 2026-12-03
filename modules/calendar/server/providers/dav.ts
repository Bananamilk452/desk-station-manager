import { DavError, objectName, sameEtag, type DavClient } from "@desk/dav";
import { buildIcs, parseIcs, updateIcs } from "../ical.ts";
import type { CalEvent, EventDraft, StoredCalendar } from "../model.ts";
import {
  ConflictError,
  ProviderError,
  type CalendarProvider,
  type RemoteCalendar,
} from "./types.ts";

// CalDAV provider (T3.16 로컬 Radicale, T3.18 일반 CalDAV). 동기화는 ETag 비교 + multiget.
// 쓰기는 If-Match(수정/삭제), If-None-Match: *(생성)로 다른 기기와의 충돌을 감지한다.

const ICS_TYPE = "text/calendar; charset=utf-8";

function toEvents(data: string, url: string, etag: string | null, fallbackTz: string): CalEvent[] {
  return parseIcs(data, fallbackTz).map((p) => ({ ...p, remoteId: url, etag, raw: data }));
}

function wrap(err: unknown): never {
  if (err instanceof DavError) {
    if (err.conflict)
      throw new ConflictError("다른 기기에서 먼저 바뀌었습니다. 새로 고친 뒤 다시 시도하세요.");
    throw new ProviderError(err.status, err.message);
  }
  throw err;
}

export class DavCalendarProvider implements CalendarProvider {
  readonly #client: DavClient;
  readonly #home: string | null;
  readonly #tz: () => Promise<string>;

  constructor(client: DavClient, homeUrl: string | null, timezone: () => Promise<string>) {
    this.#client = client;
    this.#home = homeUrl;
    this.#tz = timezone;
  }

  discover = async (): Promise<RemoteCalendar[]> => {
    try {
      const home = this.#home ?? (await this.#client.discoverHome("caldav"));
      const cols = await this.#client.listCollections(home, "caldav");
      return cols.map((c) => ({
        remoteId: c.url,
        name:
          c.displayName ??
          decodeURIComponent(new URL(c.url).pathname.split("/").filter(Boolean).at(-1) ?? "캘린더"),
        color: c.color,
        readOnly: c.readOnly,
        tz: null,
        defaultReminders: [],
      }));
    } catch (err) {
      return wrap(err);
    }
  };

  sync: CalendarProvider["sync"] = async (cal, _state, known) => {
    try {
      const tz = await this.#tz();
      const listed = await this.#client.listEtags(cal.remoteId);
      const knownByUrl = new Map<string, CalEvent[]>();
      for (const e of known) knownByUrl.set(e.remoteId, [...(knownByUrl.get(e.remoteId) ?? []), e]);
      const present = new Set(listed.map((l) => l.url));
      const changed = listed.filter((l) => {
        const k = knownByUrl.get(l.url);
        return k === undefined || !sameEtag(k[0]?.etag ?? null, l.etag);
      });
      const removed = known.filter((e) => !present.has(e.remoteId)).map((e) => e.uid);
      if (changed.length === 0 && removed.length === 0) return null;
      const objects = await this.#client.multiget(
        cal.remoteId,
        "caldav",
        changed.map((c) => c.url),
      );
      const upserts: CalEvent[] = [];
      for (const o of objects) {
        const evs = toEvents(
          o.data,
          o.url,
          o.etag ?? listed.find((l) => l.url === o.url)?.etag ?? null,
          tz,
        );
        upserts.push(...evs);
        // 같은 객체 안에서 UID가 바뀌었으면 예전 UID는 지운다
        for (const old of knownByUrl.get(o.url) ?? []) {
          if (!evs.some((e) => e.uid === old.uid)) removed.push(old.uid);
        }
      }
      return {
        full: false,
        upserts,
        removed,
        state: { ctag: null, syncToken: null, etag: null, lastModified: null },
      };
    } catch (err) {
      return wrap(err);
    }
  };

  create = async (cal: StoredCalendar, uid: string, draft: EventDraft): Promise<CalEvent> => {
    const url = new URL(
      objectName(uid, "ics"),
      cal.remoteId.endsWith("/") ? cal.remoteId : `${cal.remoteId}/`,
    ).toString();
    const ics = buildIcs(uid, { ...draft, exdates: [], overrides: [] });
    try {
      const { etag } = await this.#client.put(url, ics, ICS_TYPE, { create: true });
      const [e] = toEvents(ics, url, etag, draft.tz);
      if (e === undefined) throw new ProviderError(500, "만든 일정을 읽지 못했습니다");
      return e;
    } catch (err) {
      return wrap(err);
    }
  };

  #write = async (existing: CalEvent, wanted: CalEvent): Promise<CalEvent> => {
    // 취소한 회차는 STATUS:CANCELLED 예외 대신 EXDATE로 쓴다 (클라이언트 호환성이 더 좋다)
    const cancelled = wanted.overrides.filter((o) => o.cancelled).map((o) => o.recurrenceId);
    const next: CalEvent = {
      ...wanted,
      exdates: [...new Set([...wanted.exdates, ...cancelled])],
      overrides: wanted.overrides.filter((o) => !o.cancelled),
    };
    const ics = updateIcs(existing.raw, existing.uid, next);
    try {
      const { etag } = await this.#client.put(existing.remoteId, ics, ICS_TYPE, {
        etag: existing.etag,
      });
      const evs = toEvents(ics, existing.remoteId, etag, next.tz === "" ? "UTC" : next.tz);
      const e = evs.find((x) => x.uid === existing.uid) ?? evs[0];
      if (e === undefined) throw new ProviderError(500, "고친 일정을 읽지 못했습니다");
      return e;
    } catch (err) {
      return wrap(err);
    }
  };

  updateSeries: CalendarProvider["updateSeries"] = (_cal, existing, next) =>
    this.#write(existing, next);
  updateOccurrence: CalendarProvider["updateOccurrence"] = (_cal, existing, next) =>
    this.#write(existing, next);

  remove = async (_cal: StoredCalendar, existing: CalEvent): Promise<void> => {
    try {
      await this.#client.delete(existing.remoteId, existing.etag);
    } catch (err) {
      wrap(err);
    }
  };
}
