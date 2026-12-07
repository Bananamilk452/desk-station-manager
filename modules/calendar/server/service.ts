import { createHash, randomUUID } from "node:crypto";
import { DavClient } from "@desk/dav";
import { AccountAuthError, type ModuleContext } from "@desk/module-sdk/server";
import { davConfigSchema } from "@desk/shared";
import { z } from "zod";
import type {
  CalendarInfo,
  EventInput,
  EventPatch,
  Occurrence,
  ProviderKind,
} from "../shared/types.ts";
import { eventZone, expand } from "./expand.ts";
import { isValidRrule } from "./ical.ts";
import {
  calEventSchema,
  PALETTE,
  sourceSchema,
  storedCalendarSchema,
  syncStateSchema,
  type CalEvent,
  type EventDraft,
  type Override,
  type Source,
  type StoredCalendar,
  type SyncState,
} from "./model.ts";
import { DavCalendarProvider } from "./providers/dav.ts";
import { GoogleCalendarProvider } from "./providers/google.ts";
import { IcsProvider } from "./providers/ics.ts";
import { MicrosoftCalendarProvider } from "./providers/microsoft.ts";
import { ConflictError, ProviderError, type CalendarProvider } from "./providers/types.ts";
import { addDays, isoUtc, isValidTimeZone, parseWall, utcToWall, wallToString } from "./time.ts";

// 캘린더 서비스 (SPEC 7.4): 여러 provider의 캘린더를 모아 한 화면에 보여 주고, 쓰기를 원본에 반영한다.
// 저장: module_kv (`calendars`, `subscriptions`, `events:<id>`, `sync:<id>`). 원본이 진짜이고 이 저장소는 캐시다.

export class CalendarError extends Error {
  override name = "CalendarError";
  readonly code: "not_found" | "read_only" | "invalid" | "conflict" | "unavailable" | "reauth";
  constructor(code: CalendarError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export const LOCAL_SOURCE_ID = "local";
const LOCAL_DEFAULT_PATH = "calendar/";
const REMINDER_LAST_KEY = "reminders.last";
/** 자동화 "일정 시작 N분 전" 트리거가 보는 범위 (N 최대 1440분) */
export const UPCOMING_MS = 1440 * 60_000;
/** 서버가 오래 꺼져 있었으면 이 시간까지만 밀린 리마인더를 보낸다 */
const REMINDER_CATCHUP_MS = 15 * 60_000;

const settingsSchema = z.object({
  defaultCalendarId: z.string().default(""),
  defaultReminderMinutes: z.number().default(10),
  icsPollMinutes: z.number().default(60),
});

export function calendarId(sourceId: string, remoteId: string): string {
  return createHash("sha256").update(`${sourceId}|${remoteId}`).digest("hex").slice(0, 16);
}

function normalizeWall(v: string): string {
  return wallToString(parseWall(v));
}

export interface CalendarServiceDeps {
  fetch?: typeof fetch;
  now?: () => number;
  /** 테스트: provider를 바꿔 끼운다 */
  providerFor?: (source: Source) => CalendarProvider | null;
}

export class CalendarService {
  readonly #ctx: ModuleContext;
  readonly #deps: CalendarServiceDeps;
  readonly #locks = new Map<string, Promise<unknown>>();
  readonly #eventCache = new Map<string, CalEvent[]>();

  constructor(ctx: ModuleContext, deps: CalendarServiceDeps = {}) {
    this.#ctx = ctx;
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  async #lock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.#locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.#locks.get(key) === tail) this.#locks.delete(key);
    }
  }

  async settings() {
    const parsed = settingsSchema.safeParse(await this.#ctx.getSettings());
    return parsed.success ? parsed.data : settingsSchema.parse({});
  }

  // ── 저장소 ──────────────────────────────────────────────

  async calendars(): Promise<StoredCalendar[]> {
    return (await this.#ctx.kv.get("calendars", z.array(storedCalendarSchema))) ?? [];
  }

  async #saveCalendars(list: StoredCalendar[]) {
    await this.#ctx.kv.set("calendars", list);
  }

  async subscriptions(): Promise<Source[]> {
    return (await this.#ctx.kv.get("subscriptions", z.array(sourceSchema))) ?? [];
  }

  async events(calId: string): Promise<CalEvent[]> {
    const cached = this.#eventCache.get(calId);
    if (cached !== undefined) return cached;
    const list = (await this.#ctx.kv.get(`events:${calId}`, z.array(calEventSchema))) ?? [];
    this.#eventCache.set(calId, list);
    return list;
  }

  async #saveEvents(calId: string, list: CalEvent[]) {
    this.#eventCache.set(calId, list);
    await this.#ctx.kv.set(`events:${calId}`, list);
    this.#searchChanged();
  }

  async #dropCalendarData(calId: string) {
    this.#eventCache.delete(calId);
    await this.#ctx.kv.delete(`events:${calId}`);
    await this.#ctx.kv.delete(`sync:${calId}`);
    this.#searchChanged();
  }

  /** 검색 인덱스를 맞춘다 (T5.7). 작업 큐에서 한 번으로 묶이고, 해시가 같은 일정은 다시 넣지 않는다 */
  #searchChanged() {
    void this.#ctx.search.resync("event").catch(() => undefined);
  }

  async #state(calId: string): Promise<SyncState | null> {
    return this.#ctx.kv.get(`sync:${calId}`, syncStateSchema);
  }

  // ── 소스/provider ──────────────────────────────────────

  async sources(): Promise<Source[]> {
    const out: Source[] = [];
    if (this.#ctx.localDav !== null) {
      out.push({
        id: LOCAL_SOURCE_ID,
        kind: "local",
        accountId: null,
        url: this.#ctx.localDav.homeUrl,
        name: "이 서버",
        color: null,
      });
    }
    for (const a of await this.#ctx.accounts.list({ service: "calendar" })) {
      const kind: ProviderKind | null =
        a.kind === "google"
          ? "google"
          : a.kind === "dav"
            ? "caldav"
            : a.kind === "microsoft"
              ? "microsoft"
              : null;
      if (kind === null) continue;
      const url = a.kind === "dav" ? (davConfigSchema.safeParse(a.config).data?.url ?? null) : null;
      out.push({
        id: `acct-${a.id}`,
        kind,
        accountId: a.id,
        url,
        name: a.identity === null ? a.label : `${a.label} (${a.identity})`,
        color: null,
      });
    }
    out.push(...(await this.subscriptions()));
    return out;
  }

  async #provider(source: Source): Promise<CalendarProvider | null> {
    const override = this.#deps.providerFor?.(source);
    if (override !== undefined) return override;
    const tz = () => this.#ctx.timezone();
    const fetchFn = this.#deps.fetch ?? fetch;
    if (source.kind === "local") {
      const dav = this.#ctx.localDav;
      if (dav === null) return null;
      return new DavCalendarProvider(
        new DavClient({ serverUrl: dav.homeUrl, headers: dav.headers, fetch: fetchFn }),
        dav.homeUrl,
        tz,
      );
    }
    if (source.kind === "caldav" && source.accountId !== null && source.url !== null) {
      const cred = await this.#ctx.accounts.getCredentials(source.accountId);
      if (cred?.kind !== "dav") return null;
      const auth = `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString("base64")}`;
      return new DavCalendarProvider(
        new DavClient({ serverUrl: source.url, headers: { authorization: auth }, fetch: fetchFn }),
        null,
        tz,
      );
    }
    if (source.kind === "google" && source.accountId !== null)
      return new GoogleCalendarProvider(this.#ctx.accounts, source.accountId, tz, fetchFn);
    if (source.kind === "microsoft" && source.accountId !== null)
      return new MicrosoftCalendarProvider(this.#ctx.accounts, source.accountId, tz, fetchFn, () =>
        this.#now(),
      );
    if (source.kind === "ics" && source.url !== null)
      return new IcsProvider(source.url, source.name, tz, fetchFn);
    return null;
  }

  /** 로컬 Radicale에 기본 캘린더가 없으면 만든다 */
  async ensureLocalDefault(): Promise<void> {
    const dav = this.#ctx.localDav;
    if (dav === null) return;
    const client = new DavClient({
      serverUrl: dav.homeUrl,
      headers: dav.headers,
      fetch: this.#deps.fetch ?? fetch,
    });
    const created = await client.ensureCalendar(
      new URL(LOCAL_DEFAULT_PATH, dav.homeUrl).toString(),
      "내 캘린더",
      PALETTE[0] ?? "#e05a8a",
    );
    if (created) this.#ctx.logger.info({}, "created local default calendar");
  }

  /** 소스마다 캘린더 목록을 다시 읽어 저장 목록과 맞춘다 */
  async refreshCalendars(): Promise<StoredCalendar[]> {
    return this.#lock("calendars", async () => {
      const sources = await this.sources();
      const prev = await this.calendars();
      const next: StoredCalendar[] = [];
      for (const src of sources) {
        const mine = prev.filter((c) => c.sourceId === src.id);
        let remotes;
        try {
          const p = await this.#provider(src);
          if (p === null) throw new ProviderError(0, "연결 정보가 없습니다");
          remotes = await p.discover();
        } catch (err) {
          // 목록을 못 읽으면 기존 캘린더를 그대로 두고 오류만 표시한다
          const msg = errorText(err);
          next.push(...mine.map((c) => ({ ...c, lastError: msg })));
          continue;
        }
        remotes.forEach((r, i) => {
          const id = calendarId(src.id, r.remoteId);
          const old = mine.find((c) => c.id === id);
          next.push({
            id,
            sourceId: src.id,
            remoteId: r.remoteId,
            name: r.name,
            color:
              old?.color ??
              src.color ??
              r.color ??
              PALETTE[(prev.length + i) % PALETTE.length] ??
              "#e05a8a",
            visible: old?.visible ?? true,
            readOnly: r.readOnly,
            tz: r.tz,
            defaultReminders: r.defaultReminders,
            lastSyncAt: old?.lastSyncAt ?? null,
            lastError: old?.lastError ?? null,
          });
        });
      }
      for (const c of prev)
        if (!next.some((n) => n.id === c.id)) await this.#dropCalendarData(c.id);
      await this.#saveCalendars(next);
      return next;
    });
  }

  async #updateCalendar(id: string, patch: Partial<StoredCalendar>) {
    await this.#lock("calendars", async () => {
      const list = await this.calendars();
      await this.#saveCalendars(list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    });
  }

  // ── 동기화 (T3.21) ─────────────────────────────────────

  async syncCalendar(cal: StoredCalendar, opts: { force?: boolean } = {}): Promise<boolean> {
    const sources = await this.sources();
    const src = sources.find((s) => s.id === cal.sourceId);
    if (src === undefined) return false;
    if (src.kind === "ics" && opts.force !== true && cal.lastSyncAt !== null) {
      const minutes = (await this.settings()).icsPollMinutes;
      if (this.#now() - Date.parse(cal.lastSyncAt) < minutes * 60_000) return false;
    }
    return this.#lock(`cal:${cal.id}`, async () => {
      try {
        const p = await this.#provider(src);
        if (p === null) throw new ProviderError(0, "연결 정보가 없습니다");
        const known = await this.events(cal.id);
        const res = await p.sync(cal, await this.#state(cal.id), known);
        let changed = false;
        if (res !== null) {
          const removed = new Set(res.removed);
          const merged = res.full
            ? res.upserts
            : [
                ...known.filter(
                  (e) => !removed.has(e.uid) && !res.upserts.some((u) => u.uid === e.uid),
                ),
                ...res.upserts,
              ];
          changed = res.full || res.upserts.length > 0 || res.removed.length > 0;
          if (changed) await this.#saveEvents(cal.id, merged);
          await this.#ctx.kv.set(`sync:${cal.id}`, res.state);
        }
        await this.#updateCalendar(cal.id, {
          lastSyncAt: new Date(this.#now()).toISOString(),
          lastError: null,
        });
        return changed;
      } catch (err) {
        await this.#updateCalendar(cal.id, { lastError: errorText(err) });
        this.#ctx.logger.warn({ calendar: cal.id, err: errorText(err) }, "calendar sync failed");
        return false;
      }
    });
  }

  async syncAll(opts: { force?: boolean } = {}): Promise<{ changed: boolean }> {
    const cals = await this.refreshCalendars();
    let changed = false;
    for (const c of cals) if (await this.syncCalendar(c, opts)) changed = true;
    if (changed || opts.force === true) this.#ctx.publish("changed", { at: this.#now() });
    return { changed };
  }

  // ── 조회 ───────────────────────────────────────────────

  async calendarInfos(): Promise<CalendarInfo[]> {
    const [cals, sources, s] = await Promise.all([
      this.calendars(),
      this.sources(),
      this.settings(),
    ]);
    const def = await this.#defaultCalendarId(cals, s.defaultCalendarId);
    return cals.map((c) => {
      const src = sources.find((x) => x.id === c.sourceId);
      return {
        id: c.id,
        sourceId: c.sourceId,
        provider: src?.kind ?? "local",
        sourceName: src?.name ?? "",
        accountId: src?.accountId ?? null,
        name: c.name,
        color: c.color,
        visible: c.visible,
        readOnly: c.readOnly,
        isDefault: c.id === def,
        lastSyncAt: c.lastSyncAt,
        lastError: c.lastError,
      };
    });
  }

  async #defaultCalendarId(cals: StoredCalendar[], preferred: string): Promise<string | null> {
    const writable = cals.filter((c) => !c.readOnly);
    if (writable.some((c) => c.id === preferred)) return preferred;
    const dav = this.#ctx.localDav;
    if (dav !== null) {
      const local = writable.find(
        (c) =>
          c.sourceId === LOCAL_SOURCE_ID &&
          c.remoteId === new URL(LOCAL_DEFAULT_PATH, dav.homeUrl).toString(),
      );
      if (local !== undefined) return local.id;
    }
    return writable[0]?.id ?? null;
  }

  toOccurrences(
    cal: StoredCalendar,
    e: CalEvent,
    fromMs: number,
    toMs: number,
    displayTz: string,
  ): Occurrence[] {
    return expand(e, fromMs, toMs, displayTz).map((i) => ({
      id: `${cal.id}|${e.uid}|${i.recurrenceId ?? ""}`,
      calendarId: cal.id,
      uid: e.uid,
      // Outlook 회차는 회차마다 저장하므로 시작 시각을 회차 키로 쓴다
      recurrenceId: i.recurrenceId ?? (e.seriesId != null ? i.start : null),
      recurring: e.rrule !== null || e.seriesId != null,
      title: i.summary,
      description: i.description,
      location: i.location,
      allDay: e.allDay,
      start: e.allDay ? i.start : isoUtc(i.startMs),
      end: e.allDay ? i.end : isoUtc(i.endMs),
      tz: eventZone(e, displayTz),
      wallStart: i.start,
      wallEnd: i.end,
      rrule: e.rrule,
      reminders: e.reminders,
      status: e.status,
      attendees: e.attendees,
    }));
  }

  async list(
    fromMs: number,
    toMs: number,
  ): Promise<{ items: Occurrence[]; calendars: CalendarInfo[] }> {
    const displayTz = await this.#ctx.timezone();
    const cals = await this.calendars();
    const items: Occurrence[] = [];
    for (const c of cals) {
      if (!c.visible) continue;
      for (const e of await this.events(c.id))
        items.push(...this.toOccurrences(c, e, fromMs, toMs, displayTz));
    }
    return {
      items: items.toSorted((a, b) => a.start.localeCompare(b.start)),
      calendars: await this.calendarInfos(),
    };
  }

  // ── 쓰기 (T3.22) ───────────────────────────────────────

  async #writable(calId: string): Promise<{ cal: StoredCalendar; provider: CalendarProvider }> {
    const cal = (await this.calendars()).find((c) => c.id === calId);
    if (cal === undefined) throw new CalendarError("not_found", "캘린더를 찾을 수 없습니다");
    if (cal.readOnly) throw new CalendarError("read_only", "읽기 전용 캘린더입니다");
    const src = (await this.sources()).find((s) => s.id === cal.sourceId);
    const provider = src === undefined ? null : await this.#provider(src);
    if (provider === null) throw new CalendarError("unavailable", "캘린더 연결 정보가 없습니다");
    return { cal, provider };
  }

  #draft(input: Omit<EventInput, "calendarId">): EventDraft {
    const allDay = input.allDay;
    const tz = allDay ? "" : input.tz;
    if (!allDay && !isValidTimeZone(tz))
      throw new CalendarError("invalid", "알 수 없는 시간대입니다");
    if (input.rrule !== null && !isValidRrule(input.rrule))
      throw new CalendarError("invalid", "반복 규칙이 올바르지 않습니다");
    let start: string;
    let end: string;
    if (allDay) {
      start = input.start.slice(0, 10);
      end = input.end.slice(0, 10);
      if (end <= start) end = addDays(start, 1);
    } else {
      if (input.start.length < 16 || input.end.length < 16)
        throw new CalendarError("invalid", "시작/끝 시각이 필요합니다");
      start = normalizeWall(input.start);
      end = normalizeWall(input.end);
      if (end < start) throw new CalendarError("invalid", "끝 시각이 시작보다 빠릅니다");
    }
    return {
      summary: input.title === "" ? "(제목 없음)" : input.title,
      description: input.description,
      location: input.location,
      allDay,
      start,
      end,
      tz,
      rrule: input.rrule,
      reminders: [...new Set(input.reminders)].toSorted((a, b) => a - b),
    };
  }

  async create(input: EventInput): Promise<CalEvent> {
    const { cal, provider } = await this.#writable(input.calendarId);
    const draft = this.#draft(input);
    try {
      return await this.#lock(`cal:${cal.id}`, async () => {
        const created = await guard(() =>
          provider.create(cal, `${randomUUID()}@desk-station`, draft),
        );
        if (provider.resyncAfterWrite !== true) {
          const list = await this.events(cal.id);
          await this.#saveEvents(cal.id, [...list.filter((e) => e.uid !== created.uid), created]);
        }
        return created;
      });
    } finally {
      await this.#afterWrite(cal, provider);
    }
  }

  /** 쓰기 뒤 회차 목록이 바뀌는 provider(Outlook)는 다시 동기화한다 (락 밖에서) */
  async #afterWrite(cal: StoredCalendar, provider: CalendarProvider): Promise<void> {
    if (provider.resyncAfterWrite === true) await this.syncCalendar(cal, { force: true });
    this.#ctx.publish("changed", { calendarId: cal.id });
  }

  async #existing(calId: string, uid: string): Promise<CalEvent> {
    const e = (await this.events(calId)).find((x) => x.uid === uid);
    if (e === undefined) throw new CalendarError("not_found", "일정을 찾을 수 없습니다");
    return e;
  }

  async update(calId: string, uid: string, patch: EventPatch): Promise<CalEvent> {
    const { cal, provider } = await this.#writable(calId);
    const existing = await this.#existing(calId, uid);

    // 다른 캘린더로 옮기기: 새 캘린더에 만들고 원래 것을 지운다 (반복 예외는 옮기지 않는다)
    if (patch.calendarId !== undefined && patch.calendarId !== calId) {
      if (existing.seriesId != null)
        throw new CalendarError("invalid", "Outlook 반복 일정은 다른 캘린더로 옮길 수 없습니다");
      const target = patch.calendarId;
      const created = await this.create({
        calendarId: target,
        title: patch.title ?? existing.summary,
        description: patch.description ?? existing.description,
        location: patch.location ?? existing.location,
        allDay: patch.allDay ?? existing.allDay,
        start: patch.start ?? existing.start,
        end: patch.end ?? existing.end,
        tz: patch.tz ?? (existing.tz === "" ? await this.#ctx.timezone() : existing.tz),
        rrule: patch.rrule === undefined ? existing.rrule : patch.rrule,
        reminders: patch.reminders ?? existing.reminders,
      });
      await this.remove(calId, uid, "series", null);
      return created;
    }

    try {
      return await this.#lock(`cal:${cal.id}`, async () => {
        let next: CalEvent;
        let saved: CalEvent;
        if (existing.seriesId != null) {
          // Outlook 반복 일정의 회차: 회차 자체(이 일정만) 또는 시리즈 마스터(모든 반복)를 고친다
          const draft = this.#draft({
            title: patch.title ?? existing.summary,
            description: patch.description ?? existing.description,
            location: patch.location ?? existing.location,
            allDay: existing.allDay,
            start: patch.start ?? existing.start,
            end: patch.end ?? existing.end,
            tz: existing.tz === "" ? await this.#ctx.timezone() : existing.tz,
            rrule: patch.scope === "series" ? (patch.rrule ?? null) : null,
            reminders: patch.reminders ?? existing.reminders,
          });
          next = { ...existing, ...draft };
          saved =
            patch.scope === "series"
              ? await guard(() => provider.updateSeries(cal, existing, next))
              : await guard(() =>
                  provider.updateOccurrence(cal, existing, next, {
                    recurrenceId: existing.start,
                    cancelled: false,
                  }),
                );
        } else if (patch.scope === "occurrence") {
          if (existing.rrule === null || patch.recurrenceId === null)
            throw new CalendarError("invalid", "반복 일정의 회차를 지정하세요");
          const rid = patch.recurrenceId;
          const prev = existing.overrides.find((o) => o.recurrenceId === rid);
          const ov: Override = { ...(prev ?? { recurrenceId: rid, cancelled: false }) };
          if (patch.start !== undefined)
            ov.start = existing.allDay ? patch.start.slice(0, 10) : normalizeWall(patch.start);
          if (patch.end !== undefined)
            ov.end = existing.allDay ? patch.end.slice(0, 10) : normalizeWall(patch.end);
          if (patch.title !== undefined) ov.summary = patch.title;
          if (patch.description !== undefined) ov.description = patch.description;
          if (patch.location !== undefined) ov.location = patch.location;
          next = {
            ...existing,
            overrides: [...existing.overrides.filter((o) => o.recurrenceId !== rid), ov],
          };
          saved = await guard(() => provider.updateOccurrence(cal, existing, next, ov));
        } else {
          const tz = patch.tz ?? (existing.tz === "" ? await this.#ctx.timezone() : existing.tz);
          const draft = this.#draft({
            title: patch.title ?? existing.summary,
            description: patch.description ?? existing.description,
            location: patch.location ?? existing.location,
            allDay: patch.allDay ?? existing.allDay,
            start: patch.start ?? existing.start,
            end: patch.end ?? existing.end,
            tz,
            rrule: patch.rrule === undefined ? existing.rrule : patch.rrule,
            reminders: patch.reminders ?? existing.reminders,
          });
          // 반복 규칙이나 시작이 바뀌면 예전 회차 키가 맞지 않으므로 예외를 버린다
          const keep =
            draft.rrule === existing.rrule &&
            draft.start === existing.start &&
            draft.allDay === existing.allDay;
          next = {
            ...existing,
            ...draft,
            exdates: keep ? existing.exdates : [],
            overrides: keep ? existing.overrides : [],
          };
          saved = await guard(() => provider.updateSeries(cal, existing, next));
        }
        if (provider.resyncAfterWrite !== true) {
          const list = await this.events(cal.id);
          await this.#saveEvents(cal.id, [...list.filter((e) => e.uid !== uid), saved]);
        }
        return saved;
      });
    } finally {
      await this.#afterWrite(cal, provider);
    }
  }

  async remove(
    calId: string,
    uid: string,
    scope: "series" | "occurrence",
    recurrenceId: string | null,
  ): Promise<void> {
    const { cal, provider } = await this.#writable(calId);
    const existing = await this.#existing(calId, uid);
    try {
      await this.#lock(`cal:${cal.id}`, async () => {
        const list = await this.events(cal.id);
        if (existing.seriesId != null) {
          // Outlook 회차: 이 일정만이면 회차를, 모든 반복이면 시리즈 마스터를 지운다
          const seriesId = existing.seriesId;
          await guard(() =>
            provider.remove(
              cal,
              scope === "series" ? { ...existing, remoteId: seriesId } : existing,
            ),
          );
        } else if (scope === "occurrence" && existing.rrule !== null && recurrenceId !== null) {
          const ov: Override = { recurrenceId, cancelled: true };
          const prev = existing.overrides.find((o) => o.recurrenceId === recurrenceId);
          if (prev?.remoteId !== undefined) ov.remoteId = prev.remoteId;
          const next = {
            ...existing,
            overrides: [...existing.overrides.filter((o) => o.recurrenceId !== recurrenceId), ov],
          };
          const saved = await guard(() => provider.updateOccurrence(cal, existing, next, ov));
          await this.#saveEvents(cal.id, [...list.filter((e) => e.uid !== uid), saved]);
        } else {
          await guard(() => provider.remove(cal, existing));
          await this.#saveEvents(
            cal.id,
            list.filter((e) => e.uid !== uid),
          );
        }
      });
    } finally {
      await this.#afterWrite(cal, provider);
    }
  }

  // ── 캘린더 설정 (T3.23) ────────────────────────────────

  async patchCalendar(id: string, patch: { color?: string; visible?: boolean }): Promise<void> {
    const cal = (await this.calendars()).find((c) => c.id === id);
    if (cal === undefined) throw new CalendarError("not_found", "캘린더를 찾을 수 없습니다");
    await this.#updateCalendar(id, patch);
  }

  async addSubscription(input: {
    name: string;
    url: string;
    color?: string | undefined;
  }): Promise<StoredCalendar | null> {
    const subs = await this.subscriptions();
    if (subs.some((s) => s.url === input.url))
      throw new CalendarError("conflict", "이미 구독 중인 주소입니다");
    if (subs.length >= 50) throw new CalendarError("invalid", "구독은 50개까지 추가할 수 있습니다");
    const src: Source = {
      id: `ics-${randomUUID().slice(0, 8)}`,
      kind: "ics",
      accountId: null,
      url: input.url,
      name: input.name,
      color: input.color ?? null,
    };
    await this.#ctx.kv.set("subscriptions", [...subs, src]);
    const cals = await this.refreshCalendars();
    const cal = cals.find((c) => c.sourceId === src.id) ?? null;
    if (cal !== null) await this.syncCalendar(cal, { force: true });
    this.#ctx.publish("changed", {});
    return cal;
  }

  async removeSubscription(calId: string): Promise<void> {
    const cal = (await this.calendars()).find((c) => c.id === calId);
    if (cal === undefined || !cal.sourceId.startsWith("ics-"))
      throw new CalendarError("not_found", "구독 캘린더가 아닙니다");
    const subs = await this.subscriptions();
    await this.#ctx.kv.set(
      "subscriptions",
      subs.filter((s) => s.id !== cal.sourceId),
    );
    await this.refreshCalendars();
    this.#ctx.publish("changed", {});
  }

  // ── 리마인더 (T3.24) ───────────────────────────────────

  async reminderTick(): Promise<number> {
    const now = this.#now();
    const last = await this.#ctx.kv.get(REMINDER_LAST_KEY, z.number());
    const from = Math.max(last ?? now - 60_000, now - REMINDER_CATCHUP_MS);
    const displayTz = await this.#ctx.timezone();
    let sent = 0;
    for (const cal of await this.calendars()) {
      if (!cal.visible) continue;
      for (const e of await this.events(cal.id)) {
        // 자동화 트리거 "일정 시작 N분 전" (SDK v9): 하루 안에 시작하는 회차를 알리고, 규칙마다 N으로 거른다
        for (const occ of this.toOccurrences(cal, e, from, now + UPCOMING_MS + 1, displayTz)) {
          const startMs = e.allDay
            ? Date.parse(`${occ.start}T00:00:00Z`) - offsetOf(occ.start, displayTz)
            : Date.parse(occ.start);
          if (startMs <= from || startMs > now + UPCOMING_MS) continue;
          this.#ctx.automation.emit("calendar.before_start", {
            data: {
              event: {
                id: occ.id,
                title: occ.title,
                start: occ.allDay ? occ.start : occ.wallStart,
                end: occ.allDay ? occ.end : occ.wallEnd,
                allDay: occ.allDay,
                location: occ.location,
                calendarId: cal.id,
                calendar: cal.name,
                startMs,
                link: `/app/calendar?date=${occ.wallStart.slice(0, 10)}&event=${encodeURIComponent(occ.id)}`,
              },
              window: { from, to: now },
            },
            summary: `일정: ${occ.title}`.slice(0, 200),
          });
        }
        if (e.reminders.length === 0) continue;
        const maxMs = Math.max(...e.reminders) * 60_000;
        for (const occ of this.toOccurrences(cal, e, from, now + maxMs + 1, displayTz)) {
          const startMs = e.allDay
            ? Date.parse(`${occ.start}T00:00:00Z`) - offsetOf(occ.start, displayTz)
            : Date.parse(occ.start);
          for (const r of e.reminders) {
            const fireAt = startMs - r * 60_000;
            if (fireAt <= from || fireAt > now) continue;
            sent++;
            await this.#ctx
              .notify({
                category: "calendar.reminder",
                title: occ.title,
                body: reminderBody(occ, r, displayTz),
                link: `/app/calendar?date=${occ.wallStart.slice(0, 10)}&event=${encodeURIComponent(occ.id)}`,
                severity: "info",
                tag: `calendar.reminder:${occ.id}:${r}`,
              })
              .catch((err: unknown) =>
                this.#ctx.logger.warn({ err: errorText(err) }, "reminder notify failed"),
              );
          }
        }
      }
    }
    await this.#ctx.kv.set(REMINDER_LAST_KEY, now);
    return sent;
  }
}

function offsetOf(date: string, tz: string): number {
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  const w = utcToWall(utcMidnight, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - utcMidnight;
}

function reminderBody(occ: Occurrence, minutes: number, tz: string): string {
  const when =
    minutes === 0
      ? "지금 시작"
      : minutes % 1440 === 0
        ? `${minutes / 1440}일 뒤 시작`
        : minutes % 60 === 0
          ? `${minutes / 60}시간 뒤 시작`
          : `${minutes}분 뒤 시작`;
  const time = occ.allDay
    ? `${occ.start} 종일`
    : new Intl.DateTimeFormat("ko-KR", {
        timeZone: tz,
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(occ.start));
  return [`${when} · ${time}`, occ.location].filter((s) => s !== "").join("\n");
}

export function errorText(err: unknown): string {
  if (err instanceof AccountAuthError) return "계정을 다시 연결해야 합니다";
  if (err instanceof Error) return err.message.slice(0, 300);
  return "알 수 없는 오류";
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ConflictError) throw new CalendarError("conflict", err.message);
    if (err instanceof AccountAuthError)
      throw new CalendarError("reauth", "계정을 다시 연결해야 합니다 (연결된 계정 앱)");
    if (err instanceof ProviderError)
      throw new CalendarError(err.status === 403 ? "read_only" : "unavailable", err.message);
    throw err;
  }
}
