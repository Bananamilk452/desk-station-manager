import { AccountAuthError, type ModuleAccounts } from "@desk/module-sdk/server";
import { z } from "zod";
import type { CalEvent, EventDraft, Override, StoredCalendar, SyncState } from "../model.ts";
import {
  isoUtc,
  isValidTimeZone,
  parseWall,
  rfc3339ToWall,
  toUtcMs,
  wallToString,
} from "../time.ts";
import {
  ConflictError,
  ProviderError,
  type CalendarProvider,
  type RemoteCalendar,
} from "./types.ts";

// Google Calendar provider (T3.17): syncToken 증분 동기화, 쓰기 반영. 토큰은 ctx.accounts가 관리한다.
// 응답은 외부 입력이므로 zod로 검증한다.

const timeSchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dateTime: z.string().max(40).optional(),
  timeZone: z.string().max(64).optional(),
});

export const googleEventSchema = z.object({
  id: z.string().min(1).max(1024),
  status: z.string().optional(),
  etag: z.string().optional(),
  summary: z.string().max(10_000).optional(),
  description: z.string().max(100_000).optional(),
  location: z.string().max(10_000).optional(),
  start: timeSchema.optional(),
  end: timeSchema.optional(),
  recurrence: z.array(z.string().max(2000)).optional(),
  recurringEventId: z.string().optional(),
  originalStartTime: timeSchema.optional(),
  updated: z.string().optional(),
  reminders: z
    .object({
      useDefault: z.boolean().optional(),
      overrides: z.array(z.object({ method: z.string(), minutes: z.number() })).optional(),
    })
    .optional(),
  attendees: z
    .array(
      z.object({
        email: z.string().max(320).optional(),
        displayName: z.string().max(200).optional(),
      }),
    )
    .optional(),
});
type GoogleEvent = z.infer<typeof googleEventSchema>;

const listSchema = z.object({
  items: z.array(z.unknown()).default([]),
  nextPageToken: z.string().optional(),
  nextSyncToken: z.string().optional(),
});

const calendarListSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        summary: z.string().optional(),
        summaryOverride: z.string().optional(),
        backgroundColor: z.string().optional(),
        accessRole: z.string().optional(),
        timeZone: z.string().optional(),
        primary: z.boolean().optional(),
        defaultReminders: z.array(z.object({ method: z.string(), minutes: z.number() })).optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

/** 초기 동기화 범위: 1년 전부터 */
const INITIAL_PAST_DAYS = 365;

function tzOf(t: z.infer<typeof timeSchema> | undefined, fallback: string): string {
  const z1 = t?.timeZone;
  return z1 !== undefined && isValidTimeZone(z1) ? z1 : fallback;
}

/** Google 시각 → 벽시계/날짜 */
function localOf(
  t: z.infer<typeof timeSchema> | undefined,
  tz: string,
): { value: string; allDay: boolean } | null {
  if (t?.date !== undefined) return { value: t.date, allDay: true };
  if (t?.dateTime !== undefined) return { value: rfc3339ToWall(t.dateTime, tz), allDay: false };
  return null;
}

/** recurrence 배열에서 RRULE과 EXDATE를 꺼낸다 */
export function parseRecurrence(
  lines: string[],
  tz: string,
  allDay: boolean,
): { rrule: string | null; exdates: string[] } {
  let rrule: string | null = null;
  const exdates: string[] = [];
  for (const line of lines) {
    if (line.startsWith("RRULE:")) rrule = line.slice(6);
    else if (line.startsWith("EXDATE")) {
      const m = /^EXDATE((?:;[^:]+)*):(.+)$/.exec(line);
      if (m?.[2] === undefined) continue;
      const params = m[1] ?? "";
      const lineTz = /TZID=([^;:]+)/.exec(params)?.[1];
      for (const v of m[2].split(",")) {
        const d = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v.trim());
        if (d === null) continue;
        if (allDay || d[4] === undefined) {
          exdates.push(`${d[1]}-${d[2]}-${d[3]}`);
          continue;
        }
        const wall = `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}`;
        const srcTz =
          d[7] === "Z" ? "UTC" : lineTz !== undefined && isValidTimeZone(lineTz) ? lineTz : tz;
        exdates.push(srcTz === tz ? wall : rfc3339ToWall(isoUtc(toUtcMs(wall, srcTz)), tz));
      }
    }
  }
  return { rrule, exdates };
}

export function mapGoogleEvent(
  g: GoogleEvent,
  cal: StoredCalendar,
  displayTz: string,
): CalEvent | null {
  const tz = tzOf(g.start, cal.tz ?? displayTz);
  const start = localOf(g.start, tz);
  const end = localOf(g.end, tz);
  if (start === null) return null;
  const rec = parseRecurrence(g.recurrence ?? [], tz, start.allDay);
  const reminders =
    g.reminders?.useDefault === false
      ? (g.reminders.overrides ?? []).map((o) => o.minutes)
      : cal.defaultReminders;
  return {
    uid: g.id,
    remoteId: g.id,
    etag: g.etag ?? null,
    summary: g.summary ?? "",
    description: g.description ?? "",
    location: g.location ?? "",
    allDay: start.allDay,
    start: start.value,
    end: end?.value ?? start.value,
    tz: start.allDay ? "" : tz,
    rrule: rec.rrule,
    exdates: rec.exdates,
    overrides: [],
    reminders: [...new Set(reminders)].toSorted((a, b) => a - b).slice(0, 5),
    status:
      g.status === "cancelled" ? "cancelled" : g.status === "tentative" ? "tentative" : "confirmed",
    attendees: (g.attendees ?? []).flatMap((a) =>
      a.email === undefined ? [] : [{ email: a.email, name: a.displayName ?? null }],
    ),
    raw: null,
    updatedAt: g.updated ?? new Date(0).toISOString(),
  };
}

function exceptionOverride(g: GoogleEvent, master: CalEvent, displayTz: string): Override | null {
  const tz = master.allDay ? displayTz : master.tz;
  const orig = localOf(g.originalStartTime, tz);
  if (orig === null) return null;
  if (g.status === "cancelled")
    return { recurrenceId: orig.value, cancelled: true, remoteId: g.id };
  const s = localOf(g.start, tz);
  const e = localOf(g.end, tz);
  return {
    recurrenceId: orig.value,
    cancelled: false,
    remoteId: g.id,
    ...(s === null ? {} : { start: s.value }),
    ...(e === null ? {} : { end: e.value }),
    ...(g.summary === undefined ? {} : { summary: g.summary }),
    ...(g.description === undefined ? {} : { description: g.description }),
    ...(g.location === undefined ? {} : { location: g.location }),
  };
}

function googleTime(value: string, tz: string, allDay: boolean) {
  if (allDay) return { date: value.slice(0, 10) };
  return { dateTime: wallToString(parseWall(value)), timeZone: tz };
}

/** 반복 일정 한 회차의 Google 인스턴스 ID: `<id>_<UTC 시각>` 또는 `<id>_<날짜>` */
export function instanceId(master: CalEvent, recurrenceId: string): string {
  if (master.allDay) return `${master.remoteId}_${recurrenceId.slice(0, 10).replaceAll("-", "")}`;
  const utc = isoUtc(toUtcMs(recurrenceId, master.tz)).replaceAll(/[-:]/g, "");
  return `${master.remoteId}_${utc}`;
}

export class GoogleCalendarProvider implements CalendarProvider {
  readonly #accounts: ModuleAccounts;
  readonly #accountId: string;
  readonly #tz: () => Promise<string>;
  readonly #fetch: typeof fetch;

  constructor(
    accounts: ModuleAccounts,
    accountId: string,
    timezone: () => Promise<string>,
    fetchFn: typeof fetch = fetch,
  ) {
    this.#accounts = accounts;
    this.#accountId = accountId;
    this.#tz = timezone;
    this.#fetch = fetchFn;
  }

  #base(): string {
    return `${this.#accounts.endpoints().googleApi.replace(/\/$/, "")}/calendar/v3`;
  }

  async #call(
    path: string,
    init: { method?: string; body?: unknown; ifMatch?: string | null } = {},
  ): Promise<unknown> {
    const token = await this.#accounts.getAccessToken(this.#accountId);
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.ifMatch !== undefined && init.ifMatch !== null) headers["if-match"] = init.ifMatch;
    let res: Response;
    try {
      res = await this.#fetch(`${this.#base()}${path}`, {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new ProviderError(
        0,
        `Google에 연결하지 못했습니다: ${err instanceof Error ? err.message : ""}`,
      );
    }
    if (res.status === 204) return null;
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = z.object({ error: z.object({ message: z.string() }) }).safeParse(body);
      const text = msg.success ? msg.data.error.message.slice(0, 200) : `HTTP ${res.status}`;
      if (res.status === 401) {
        await this.#accounts.reportAuthFailure(
          this.#accountId,
          `Google API가 토큰을 거절했습니다: ${text}`,
        );
        throw new AccountAuthError(this.#accountId, text);
      }
      if (res.status === 412)
        throw new ConflictError("Google에서 먼저 바뀌었습니다. 새로 고친 뒤 다시 시도하세요.");
      throw new ProviderError(res.status, `Google Calendar: ${text}`);
    }
    return body;
  }

  discover = async (): Promise<RemoteCalendar[]> => {
    const out: RemoteCalendar[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const q = new URLSearchParams({ minAccessRole: "reader", maxResults: "250" });
      if (pageToken !== undefined) q.set("pageToken", pageToken);
      const res = calendarListSchema.parse(
        await this.#call(`/users/me/calendarList?${q.toString()}`),
      );
      for (const c of res.items) {
        out.push({
          remoteId: c.id,
          name: c.summaryOverride ?? c.summary ?? c.id,
          color:
            c.backgroundColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(c.backgroundColor)
              ? c.backgroundColor
              : null,
          readOnly: c.accessRole !== "owner" && c.accessRole !== "writer",
          tz: c.timeZone !== undefined && isValidTimeZone(c.timeZone) ? c.timeZone : null,
          defaultReminders: (c.defaultReminders ?? []).map((r) => r.minutes),
        });
      }
      pageToken = res.nextPageToken;
      if (pageToken === undefined) break;
    }
    return out;
  };

  sync: CalendarProvider["sync"] = async (cal, state, known) => {
    const displayTz = await this.#tz();
    const items: GoogleEvent[] = [];
    let full = state?.syncToken == null;
    let nextSyncToken: string | null = null;
    const run = async (token: string | null) => {
      items.length = 0;
      let pageToken: string | undefined;
      for (let page = 0; page < 100; page++) {
        const q = new URLSearchParams({
          maxResults: "250",
          singleEvents: "false",
          showDeleted: "true",
        });
        if (token !== null) q.set("syncToken", token);
        else q.set("timeMin", new Date(Date.now() - INITIAL_PAST_DAYS * 86_400_000).toISOString());
        if (pageToken !== undefined) q.set("pageToken", pageToken);
        const res = listSchema.parse(
          await this.#call(`/calendars/${encodeURIComponent(cal.remoteId)}/events?${q.toString()}`),
        );
        for (const it of res.items) {
          const p = googleEventSchema.safeParse(it);
          if (p.success) items.push(p.data);
        }
        pageToken = res.nextPageToken;
        if (pageToken === undefined) {
          nextSyncToken = res.nextSyncToken ?? null;
          break;
        }
      }
    };
    try {
      await run(state?.syncToken ?? null);
    } catch (err) {
      // syncToken 만료(410 Gone): 처음부터 다시
      if (err instanceof ProviderError && err.status === 410) {
        full = true;
        await run(null);
      } else throw err;
    }
    if (!full && items.length === 0) {
      return nextSyncToken === null
        ? null
        : {
            full: false,
            upserts: [],
            removed: [],
            state: { ...emptyState(), syncToken: nextSyncToken },
          };
    }

    const byId = new Map<string, CalEvent>(
      full ? [] : known.map((e) => [e.uid, structuredClone(e)]),
    );
    const touched = new Set<string>();
    const removed: string[] = [];
    const exceptions: GoogleEvent[] = [];
    for (const g of items) {
      if (g.recurringEventId !== undefined) {
        exceptions.push(g);
        continue;
      }
      if (g.status === "cancelled") {
        byId.delete(g.id);
        removed.push(g.id);
        continue;
      }
      const mapped = mapGoogleEvent(g, cal, displayTz);
      if (mapped === null) continue;
      const prev = byId.get(g.id);
      // 마스터만 바뀌면 기존 예외는 유지한다
      if (prev !== undefined && !full) mapped.overrides = prev.overrides;
      byId.set(g.id, mapped);
      touched.add(g.id);
    }
    for (const g of exceptions) {
      const masterId = g.recurringEventId ?? "";
      const master = byId.get(masterId);
      if (master === undefined) continue;
      const ov = exceptionOverride(g, master, displayTz);
      if (ov === null) continue;
      master.overrides = [
        ...master.overrides.filter((o) => o.recurrenceId !== ov.recurrenceId),
        ov,
      ];
      touched.add(masterId);
    }
    const upserts = [...touched].flatMap((id) => {
      const e = byId.get(id);
      return e === undefined ? [] : [e];
    });
    return { full, upserts, removed, state: { ...emptyState(), syncToken: nextSyncToken } };
  };

  #body(draft: EventDraft, exdates: string[]) {
    const recurrence: string[] = [];
    if (draft.rrule !== null) {
      recurrence.push(`RRULE:${draft.rrule}`);
      for (const x of exdates) {
        recurrence.push(
          draft.allDay
            ? `EXDATE;VALUE=DATE:${x.slice(0, 10).replaceAll("-", "")}`
            : `EXDATE;TZID=${draft.tz}:${x.replaceAll(/[-:]/g, "")}`,
        );
      }
    }
    return {
      summary: draft.summary,
      description: draft.description,
      location: draft.location,
      start: googleTime(draft.start, draft.tz, draft.allDay),
      end: googleTime(draft.end, draft.tz, draft.allDay),
      recurrence,
      reminders: {
        useDefault: false,
        overrides: draft.reminders.map((minutes) => ({ method: "popup", minutes })),
      },
    };
  }

  create = async (cal: StoredCalendar, _uid: string, draft: EventDraft): Promise<CalEvent> => {
    const res = googleEventSchema.parse(
      await this.#call(`/calendars/${encodeURIComponent(cal.remoteId)}/events`, {
        method: "POST",
        body: this.#body(draft, []),
      }),
    );
    const e = mapGoogleEvent(res, cal, await this.#tz());
    if (e === null) throw new ProviderError(500, "만든 일정을 읽지 못했습니다");
    return e;
  };

  updateSeries: CalendarProvider["updateSeries"] = async (cal, existing, next) => {
    const res = googleEventSchema.parse(
      await this.#call(
        `/calendars/${encodeURIComponent(cal.remoteId)}/events/${encodeURIComponent(existing.remoteId)}`,
        { method: "PATCH", body: this.#body(next, next.exdates), ifMatch: existing.etag },
      ),
    );
    const e = mapGoogleEvent(res, cal, await this.#tz());
    if (e === null) throw new ProviderError(500, "고친 일정을 읽지 못했습니다");
    return { ...e, overrides: next.overrides };
  };

  updateOccurrence: CalendarProvider["updateOccurrence"] = async (cal, existing, next, ov) => {
    const id = ov.remoteId ?? instanceId(existing, ov.recurrenceId);
    const path = `/calendars/${encodeURIComponent(cal.remoteId)}/events/${encodeURIComponent(id)}`;
    if (ov.cancelled) {
      await this.#call(path, { method: "DELETE" }).catch((err: unknown) => {
        if (err instanceof ProviderError && err.status === 410) return null;
        throw err;
      });
      return next;
    }
    const tz = existing.allDay ? "" : existing.tz;
    const body: Record<string, unknown> = {};
    if (ov.start !== undefined) body["start"] = googleTime(ov.start, tz, existing.allDay);
    if (ov.end !== undefined) body["end"] = googleTime(ov.end, tz, existing.allDay);
    if (ov.summary !== undefined) body["summary"] = ov.summary;
    if (ov.description !== undefined) body["description"] = ov.description;
    if (ov.location !== undefined) body["location"] = ov.location;
    const res = googleEventSchema.parse(await this.#call(path, { method: "PATCH", body }));
    return {
      ...next,
      overrides: next.overrides.map((o) =>
        o.recurrenceId === ov.recurrenceId ? { ...o, remoteId: res.id } : o,
      ),
    };
  };

  remove = async (cal: StoredCalendar, existing: CalEvent): Promise<void> => {
    await this.#call(
      `/calendars/${encodeURIComponent(cal.remoteId)}/events/${encodeURIComponent(existing.remoteId)}`,
      { method: "DELETE" },
    ).catch((err: unknown) => {
      if (err instanceof ProviderError && (err.status === 410 || err.status === 404)) return null;
      throw err;
    });
  };
}

function emptyState(): SyncState {
  return { ctag: null, syncToken: null, etag: null, lastModified: null };
}
