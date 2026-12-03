import ICAL from "ical.js";
import { AccountAuthError, type ModuleAccounts } from "@desk/module-sdk/server";
import { z } from "zod";
import type { CalEvent, EventDraft, StoredCalendar, SyncState } from "../model.ts";
import {
  dateToString,
  isoUtc,
  isValidTimeZone,
  parseWall,
  toUtcMs,
  utcToWall,
  wallToString,
} from "../time.ts";
import {
  ConflictError,
  ProviderError,
  type CalendarProvider,
  type RemoteCalendar,
} from "./types.ts";

// Microsoft Graph(Outlook) 캘린더 provider (T3.20, ADR 022).
// Graph의 `events` 컬렉션은 delta를 지원하지 않으므로 `calendarView/delta`(기간 안의 회차로 펼친 목록)로 증분 동기화한다.
// 그래서 반복 일정은 회차마다 따로 저장하고(`seriesId`에 시리즈 마스터 ID), 시리즈 단위 수정은 마스터에 반영한 뒤 다시 동기화한다.

/** 동기화 기간: 1년 전 ~ 2년 뒤. 30일이 지나면 기간을 새로 잡아 처음부터 받는다 */
const PAST_DAYS = 365;
const FUTURE_DAYS = 730;
const WINDOW_REFRESH_MS = 30 * 86_400_000;

const dateTimeTz = z.object({
  dateTime: z.string().max(40),
  timeZone: z.string().max(100).optional(),
});

export const graphEventSchema = z.object({
  id: z.string().min(1).max(2048),
  "@removed": z.object({ reason: z.string().optional() }).optional(),
  "@odata.etag": z.string().optional(),
  changeKey: z.string().optional(),
  subject: z.string().max(10_000).nullable().optional(),
  body: z
    .object({ contentType: z.string().optional(), content: z.string().max(200_000).optional() })
    .nullable()
    .optional(),
  bodyPreview: z.string().max(10_000).nullable().optional(),
  location: z
    .object({ displayName: z.string().max(10_000).nullable().optional() })
    .nullable()
    .optional(),
  start: dateTimeTz.optional(),
  end: dateTimeTz.optional(),
  isAllDay: z.boolean().optional(),
  isCancelled: z.boolean().optional(),
  type: z.string().optional(),
  seriesMasterId: z.string().nullable().optional(),
  isReminderOn: z.boolean().optional(),
  reminderMinutesBeforeStart: z.number().optional(),
  showAs: z.string().optional(),
  originalStartTimeZone: z.string().max(100).nullable().optional(),
  lastModifiedDateTime: z.string().optional(),
  attendees: z
    .array(
      z.object({
        emailAddress: z
          .object({ address: z.string().max(320).optional(), name: z.string().max(200).optional() })
          .optional(),
      }),
    )
    .optional(),
});
type GraphEvent = z.infer<typeof graphEventSchema>;

const calendarsSchema = z.object({
  value: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        hexColor: z.string().optional(),
        canEdit: z.boolean().optional(),
        isDefaultCalendar: z.boolean().optional(),
      }),
    )
    .default([]),
  "@odata.nextLink": z.string().optional(),
});

const pageSchema = z.object({
  value: z.array(z.unknown()).default([]),
  "@odata.nextLink": z.string().optional(),
  "@odata.deltaLink": z.string().optional(),
});

/** Graph `dateTime`(시간대 없는 값, UTC 요청) → UTC ms */
function graphUtcMs(t: z.infer<typeof dateTimeTz>): number {
  const base = t.dateTime.replace(/\.\d+$/, "").slice(0, 19);
  return toUtcMs(
    base,
    t.timeZone !== undefined && isValidTimeZone(t.timeZone) ? t.timeZone : "UTC",
  );
}

/** HTML 본문을 평문으로 (정화가 아니라 표시용 텍스트 추출) */
export function htmlToText(html: string): string {
  return html
    .replaceAll(/<\s*(br|\/p|\/div|\/li)\s*\/?>/gi, "\n")
    .replaceAll(/<[^>]*>/g, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}

export function mapGraphEvent(g: GraphEvent, displayTz: string): CalEvent | null {
  if (g.start === undefined || g.end === undefined) return null;
  const allDay = g.isAllDay === true;
  const tz =
    g.originalStartTimeZone != null && isValidTimeZone(g.originalStartTimeZone)
      ? g.originalStartTimeZone
      : displayTz;
  let start: string;
  let end: string;
  if (allDay) {
    // 종일 일정은 날짜 경계(자정)로 온다
    start = g.start.dateTime.slice(0, 10);
    end = g.end.dateTime.slice(0, 10);
    if (end <= start) end = start;
  } else {
    start = wallToString(utcToWall(graphUtcMs(g.start), tz));
    end = wallToString(utcToWall(graphUtcMs(g.end), tz));
  }
  const html = g.body?.contentType?.toLowerCase() === "html";
  const content = g.body?.content ?? g.bodyPreview ?? "";
  return {
    uid: g.id,
    remoteId: g.id,
    etag: g["@odata.etag"] ?? g.changeKey ?? null,
    summary: g.subject ?? "",
    description: html ? htmlToText(content) : content,
    location: g.location?.displayName ?? "",
    allDay,
    start,
    end,
    tz: allDay ? "" : tz,
    rrule: null,
    exdates: [],
    overrides: [],
    reminders:
      g.isReminderOn === true && g.reminderMinutesBeforeStart !== undefined
        ? [g.reminderMinutesBeforeStart]
        : [],
    status:
      g.isCancelled === true ? "cancelled" : g.showAs === "tentative" ? "tentative" : "confirmed",
    attendees: (g.attendees ?? []).flatMap((a) =>
      a.emailAddress?.address === undefined
        ? []
        : [{ email: a.emailAddress.address, name: a.emailAddress.name ?? null }],
    ),
    raw: null,
    ...((g.type === "occurrence" || g.type === "exception") && g.seriesMasterId != null
      ? { seriesId: g.seriesMasterId }
      : {}),
    updatedAt: g.lastModifiedDateTime ?? new Date(0).toISOString(),
  };
}

const DAY_NAMES: Record<string, string> = {
  SU: "sunday",
  MO: "monday",
  TU: "tuesday",
  WE: "wednesday",
  TH: "thursday",
  FR: "friday",
  SA: "saturday",
};
const INDEX: Record<number, string> = {
  1: "first",
  2: "second",
  3: "third",
  4: "fourth",
  [-1]: "last",
};

/** RRULE → Graph `patternedRecurrence`. 표현할 수 없는 규칙은 ProviderError */
export function rruleToGraph(
  rrule: string,
  startDate: string,
  tz: string,
): Record<string, unknown> {
  let r;
  try {
    r = ICAL.Recur.fromString(rrule);
  } catch {
    throw new ProviderError(400, "반복 규칙을 읽지 못했습니다");
  }
  const unsupported = () =>
    new ProviderError(400, `Outlook에서 지원하지 않는 반복 규칙입니다: ${rrule}`);
  const interval = r.interval ?? 1;
  const [y, m, d] = startDate.split("-").map(Number);
  const byDay = r.getComponent("BYDAY").map(String);
  const byMonthDay = r.getComponent("BYMONTHDAY").map(Number);
  let pattern: Record<string, unknown>;
  switch (r.freq) {
    case "DAILY":
      pattern = { type: "daily", interval };
      break;
    case "WEEKLY": {
      const days = (
        byDay.length === 0
          ? [
              ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
                new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()
              ] ?? "MO",
            ]
          : byDay
      ).map((x) => DAY_NAMES[x.slice(-2)]);
      if (days.some((x) => x === undefined)) throw unsupported();
      pattern = { type: "weekly", interval, daysOfWeek: days, firstDayOfWeek: "sunday" };
      break;
    }
    case "MONTHLY": {
      if (byDay.length === 1) {
        const mm = /^([+-]?\d)?([A-Z]{2})$/.exec(byDay[0] ?? "");
        const index = INDEX[Number(mm?.[1] ?? "1")];
        const day = DAY_NAMES[mm?.[2] ?? ""];
        if (index === undefined || day === undefined) throw unsupported();
        pattern = { type: "relativeMonthly", interval, daysOfWeek: [day], index };
      } else if (byDay.length === 0) {
        pattern = { type: "absoluteMonthly", interval, dayOfMonth: byMonthDay[0] ?? d };
      } else throw unsupported();
      break;
    }
    case "YEARLY":
      pattern = { type: "absoluteYearly", interval, dayOfMonth: byMonthDay[0] ?? d, month: m };
      break;
    default:
      throw unsupported();
  }
  let range: Record<string, unknown> = { type: "noEnd", startDate, recurrenceTimeZone: tz };
  if (r.count !== null && r.count !== undefined)
    range = { type: "numbered", startDate, numberOfOccurrences: r.count, recurrenceTimeZone: tz };
  else if (r.until !== null && r.until !== undefined)
    range = {
      type: "endDate",
      startDate,
      endDate: dateToString({ y: r.until.year, m: r.until.month, d: r.until.day }),
      recurrenceTimeZone: tz,
    };
  return { pattern, range };
}

function graphTime(value: string, tz: string, allDay: boolean) {
  if (allDay) return { dateTime: `${value.slice(0, 10)}T00:00:00`, timeZone: "UTC" };
  // 시간대 이름을 Windows/IANA로 맞추는 대신 UTC로 보낸다
  return {
    dateTime: isoUtc(toUtcMs(wallToString(parseWall(value)), tz)).replace("Z", ""),
    timeZone: "UTC",
  };
}

export class MicrosoftCalendarProvider implements CalendarProvider {
  /** 쓰기 뒤에는 회차 목록이 바뀌므로 서비스가 다시 동기화한다 */
  readonly resyncAfterWrite = true;
  readonly #accounts: ModuleAccounts;
  readonly #accountId: string;
  readonly #tz: () => Promise<string>;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(
    accounts: ModuleAccounts,
    accountId: string,
    timezone: () => Promise<string>,
    fetchFn: typeof fetch = fetch,
    now: () => number = Date.now,
  ) {
    this.#accounts = accounts;
    this.#accountId = accountId;
    this.#tz = timezone;
    this.#fetch = fetchFn;
    this.#now = now;
  }

  #base(): string {
    return `${this.#accounts.endpoints().microsoftGraph.replace(/\/$/, "")}/v1.0`;
  }

  async #call(
    pathOrUrl: string,
    init: { method?: string; body?: unknown; ifMatch?: string | null } = {},
  ): Promise<unknown> {
    const token = await this.#accounts.getAccessToken(this.#accountId, { resource: "graph" });
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      prefer: 'outlook.timezone="UTC", odata.maxpagesize=200',
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.ifMatch !== undefined && init.ifMatch !== null) headers["if-match"] = init.ifMatch;
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${this.#base()}${pathOrUrl}`;
    // delta/next 링크는 Graph가 준 주소다. 다른 호스트로는 토큰을 보내지 않는다.
    if (new URL(url).origin !== new URL(this.#base()).origin)
      throw new ProviderError(502, "Graph가 다른 호스트로 안내했습니다");
    let res: Response;
    try {
      res = await this.#fetch(url, {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new ProviderError(
        0,
        `Microsoft에 연결하지 못했습니다: ${err instanceof Error ? err.message : ""}`,
      );
    }
    if (res.status === 204) return null;
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = z
        .object({ error: z.object({ code: z.string().optional(), message: z.string() }) })
        .safeParse(body);
      const text = msg.success ? msg.data.error.message.slice(0, 200) : `HTTP ${res.status}`;
      if (res.status === 401) {
        await this.#accounts.reportAuthFailure(
          this.#accountId,
          `Microsoft Graph가 토큰을 거절했습니다: ${text}`,
        );
        throw new AccountAuthError(this.#accountId, text);
      }
      if (res.status === 412)
        throw new ConflictError("Outlook에서 먼저 바뀌었습니다. 새로 고친 뒤 다시 시도하세요.");
      if (
        res.status === 410 ||
        (msg.success && /syncStateNotFound|resyncRequired/i.test(msg.data.error.code ?? ""))
      )
        throw new ProviderError(410, "delta 토큰이 만료되었습니다");
      throw new ProviderError(res.status, `Outlook 캘린더: ${text}`);
    }
    return body;
  }

  discover = async (): Promise<RemoteCalendar[]> => {
    const out: RemoteCalendar[] = [];
    let next: string | undefined = "/me/calendars?$top=100";
    for (let page = 0; page < 20 && next !== undefined; page++) {
      const res = calendarsSchema.parse(await this.#call(next));
      for (const c of res.value) {
        out.push({
          remoteId: c.id,
          name: c.name ?? "캘린더",
          color:
            c.hexColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(c.hexColor) ? c.hexColor : null,
          readOnly: c.canEdit === false,
          tz: null,
          defaultReminders: [],
        });
      }
      next = res["@odata.nextLink"];
    }
    return out;
  };

  sync: CalendarProvider["sync"] = async (cal, state) => {
    const displayTz = await this.#tz();
    const now = this.#now();
    const windowStart = state?.lastModified ?? null;
    const fresh =
      state?.syncToken == null ||
      windowStart === null ||
      now - Date.parse(windowStart) > WINDOW_REFRESH_MS;
    const run = async (full: boolean, token: string | null) => {
      const items: GraphEvent[] = [];
      let start = windowStart ?? new Date(now - PAST_DAYS * 86_400_000).toISOString();
      let url: string;
      if (full || token === null) {
        start = new Date(now - PAST_DAYS * 86_400_000).toISOString();
        const end = new Date(now + FUTURE_DAYS * 86_400_000).toISOString();
        url = `/me/calendars/${encodeURIComponent(cal.remoteId)}/calendarView/delta?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}`;
      } else url = token;
      let deltaLink: string | null = null;
      for (let page = 0; page < 200; page++) {
        const res = pageSchema.parse(await this.#call(url));
        for (const it of res.value) {
          const p = graphEventSchema.safeParse(it);
          if (p.success) items.push(p.data);
        }
        if (res["@odata.nextLink"] !== undefined) url = res["@odata.nextLink"];
        else {
          deltaLink = res["@odata.deltaLink"] ?? null;
          break;
        }
      }
      return { items, deltaLink, start };
    };
    let full = fresh;
    let result;
    try {
      result = await run(full, state?.syncToken ?? null);
    } catch (err) {
      if (err instanceof ProviderError && err.status === 410) {
        full = true;
        result = await run(true, null);
      } else throw err;
    }
    const newState: SyncState = {
      ctag: null,
      etag: null,
      syncToken: result.deltaLink,
      lastModified: result.start,
    };
    if (!full && result.items.length === 0)
      return { full: false, upserts: [], removed: [], state: newState };
    const upserts: CalEvent[] = [];
    const removed: string[] = [];
    for (const g of result.items) {
      if (g["@removed"] !== undefined || g.isCancelled === true || g.type === "seriesMaster") {
        if (g.type !== "seriesMaster") removed.push(g.id);
        continue;
      }
      const e = mapGraphEvent(g, displayTz);
      if (e !== null) upserts.push(e);
    }
    return { full, upserts, removed, state: newState };
  };

  #body(draft: EventDraft, withRecurrence: boolean) {
    const body: Record<string, unknown> = {
      subject: draft.summary,
      body: { contentType: "text", content: draft.description },
      location: { displayName: draft.location },
      isAllDay: draft.allDay,
      start: graphTime(draft.start, draft.tz, draft.allDay),
      end: graphTime(draft.end, draft.tz, draft.allDay),
      isReminderOn: draft.reminders.length > 0,
      ...(draft.reminders[0] === undefined
        ? {}
        : { reminderMinutesBeforeStart: draft.reminders[0] }),
    };
    if (withRecurrence && draft.rrule !== null)
      body["recurrence"] = rruleToGraph(
        draft.rrule,
        draft.start.slice(0, 10),
        draft.tz === "" ? "UTC" : draft.tz,
      );
    return body;
  }

  create = async (cal: StoredCalendar, _uid: string, draft: EventDraft): Promise<CalEvent> => {
    const res = graphEventSchema.parse(
      await this.#call(`/me/calendars/${encodeURIComponent(cal.remoteId)}/events`, {
        method: "POST",
        body: this.#body(draft, true),
      }),
    );
    const e = mapGraphEvent(res, await this.#tz());
    if (e === null) throw new ProviderError(500, "만든 일정을 읽지 못했습니다");
    return e;
  };

  /** 시리즈 전체: 회차였다면 마스터를 고친다 (시각은 같은 만큼 옮긴다). 반복 규칙은 새로 정했을 때만 바꾼다 */
  updateSeries: CalendarProvider["updateSeries"] = async (_cal, existing, next) => {
    if (existing.seriesId == null) {
      const res = graphEventSchema.parse(
        await this.#call(`/me/events/${encodeURIComponent(existing.remoteId)}`, {
          method: "PATCH",
          body: this.#body(next, next.rrule !== null),
          ifMatch: existing.etag,
        }),
      );
      return mapGraphEvent(res, await this.#tz()) ?? next;
    }
    const master = graphEventSchema.parse(
      await this.#call(`/me/events/${encodeURIComponent(existing.seriesId)}`),
    );
    const tz = existing.tz === "" ? "UTC" : existing.tz;
    const shift = toUtcMs(next.start, next.tz === "" ? tz : next.tz) - toUtcMs(existing.start, tz);
    const length =
      toUtcMs(next.end, next.tz === "" ? tz : next.tz) -
      toUtcMs(next.start, next.tz === "" ? tz : next.tz);
    const body: Record<string, unknown> = {
      subject: next.summary,
      body: { contentType: "text", content: next.description },
      location: { displayName: next.location },
      isReminderOn: next.reminders.length > 0,
      ...(next.reminders[0] === undefined ? {} : { reminderMinutesBeforeStart: next.reminders[0] }),
    };
    if (
      (shift !== 0 || length !== toUtcMs(existing.end, tz) - toUtcMs(existing.start, tz)) &&
      master.start !== undefined &&
      !existing.allDay
    ) {
      const ms = graphUtcMs(master.start) + shift;
      body["start"] = { dateTime: isoUtc(ms).replace("Z", ""), timeZone: "UTC" };
      body["end"] = { dateTime: isoUtc(ms + length).replace("Z", ""), timeZone: "UTC" };
    }
    if (next.rrule !== null)
      body["recurrence"] = rruleToGraph(next.rrule, next.start.slice(0, 10), tz);
    await this.#call(`/me/events/${encodeURIComponent(existing.seriesId)}`, {
      method: "PATCH",
      body,
    });
    return next;
  };

  /** 한 회차만: 회차(인스턴스) 자체를 고치거나 지운다 */
  updateOccurrence: CalendarProvider["updateOccurrence"] = async (_cal, existing, next, ov) => {
    if (ov.cancelled) {
      await this.#call(`/me/events/${encodeURIComponent(existing.remoteId)}`, { method: "DELETE" });
      return next;
    }
    const res = graphEventSchema.parse(
      await this.#call(`/me/events/${encodeURIComponent(existing.remoteId)}`, {
        method: "PATCH",
        body: this.#body(next, false),
        ifMatch: existing.etag,
      }),
    );
    return mapGraphEvent(res, await this.#tz()) ?? next;
  };

  remove = async (_cal: StoredCalendar, existing: CalEvent): Promise<void> => {
    await this.#call(`/me/events/${encodeURIComponent(existing.remoteId)}`, {
      method: "DELETE",
    }).catch((err: unknown) => {
      if (err instanceof ProviderError && err.status === 404) return null;
      throw err;
    });
  };
}
