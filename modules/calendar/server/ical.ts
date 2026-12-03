import ICAL from "ical.js";
import type { CalEvent, EventDraft, Override } from "./model.ts";
import {
  addDays,
  addSecondsToWall,
  dateToString,
  isValidTimeZone,
  toUtcMs,
  utcToWall,
  wallDiffSeconds,
  wallToString,
} from "./time.ts";

// iCalendar ↔ 내부 모델 (T3.15, ADR 019). 파싱은 ical.js. 원본 객체를 고칠 때는 모르는 속성을 보존한다.

type IcalTime = InstanceType<typeof ICAL.Time>;
type IcalComponent = InstanceType<typeof ICAL.Component>;
type IcalProperty = InstanceType<typeof ICAL.Property>;

export type ParsedEvent = Omit<CalEvent, "remoteId" | "etag" | "raw">;

const PRODID = "-//Desk Station//Calendar 1.0//KO";

function isTime(v: unknown): v is IcalTime {
  return v instanceof ICAL.Time;
}

function str(comp: IcalComponent, name: string): string {
  const v = comp.getFirstPropertyValue(name);
  return typeof v === "string" ? v : "";
}

function wallOf(t: IcalTime): string {
  return wallToString({ y: t.year, m: t.month, d: t.day, h: t.hour, mi: t.minute, s: t.second });
}

function isUtc(t: IcalTime): boolean {
  return t.zone === ICAL.Timezone.utcTimezone || t.zone?.tzid === "UTC";
}

interface Local {
  value: string;
  tz: string;
  allDay: boolean;
}

/** ICAL 시각 → (벽시계, 시간대). IANA가 아닌 TZID(예: Windows 이름)는 UTC로 바꾼 뒤 기본 시간대로 옮긴다. */
function toLocal(t: IcalTime, prop: IcalProperty | null, fallbackTz: string): Local {
  if (t.isDate)
    return { value: dateToString({ y: t.year, m: t.month, d: t.day }), tz: "", allDay: true };
  if (isUtc(t)) return { value: wallOf(t), tz: "UTC", allDay: false };
  const tzid = prop?.getFirstParameter("tzid");
  if (typeof tzid === "string" && tzid !== "") {
    if (isValidTimeZone(tzid)) return { value: wallOf(t), tz: tzid, allDay: false };
    const ms = t.toUnixTime() * 1000;
    return { value: wallToString(utcToWall(ms, fallbackTz)), tz: fallbackTz, allDay: false };
  }
  // 떠 있는(floating) 시각: 소유자 시간대로 본다
  return { value: wallOf(t), tz: fallbackTz, allDay: false };
}

/** 다른 시간대의 시각을 기준 시간대의 벽시계로 */
function inZone(l: Local, tz: string): string {
  if (l.allDay || l.tz === tz || tz === "") return l.value;
  const ms = toUtcMs(l.value, l.tz === "" ? "UTC" : l.tz);
  return wallToString(utcToWall(ms, tz));
}

function reminders(comp: IcalComponent): number[] {
  const out: number[] = [];
  for (const alarm of comp.getAllSubcomponents("valarm")) {
    const trig = alarm.getFirstProperty("trigger");
    const v = trig?.getFirstValue();
    if (v instanceof ICAL.Duration) {
      const related = trig?.getFirstParameter("related");
      if (related === "END") continue;
      const sec = v.toSeconds();
      if (sec <= 0) out.push(Math.round(-sec / 60));
    }
  }
  return [...new Set(out)].toSorted((a, b) => a - b).slice(0, 5);
}

function attendees(comp: IcalComponent): CalEvent["attendees"] {
  return comp.getAllProperties("attendee").flatMap((p) => {
    const v = p.getFirstValue();
    if (typeof v !== "string") return [];
    const email = v.replace(/^mailto:/i, "").trim();
    if (email === "") return [];
    const cn = p.getFirstParameter("cn");
    return [{ email, name: typeof cn === "string" && cn !== "" ? cn : null }];
  });
}

function status(comp: IcalComponent): CalEvent["status"] {
  const s = str(comp, "status").toUpperCase();
  return s === "CANCELLED" ? "cancelled" : s === "TENTATIVE" ? "tentative" : "confirmed";
}

function startEnd(comp: IcalComponent, fallbackTz: string): { start: Local; end: Local } | null {
  const dtstartProp = comp.getFirstProperty("dtstart");
  const dtstart = dtstartProp?.getFirstValue();
  if (!isTime(dtstart)) return null;
  const start = toLocal(dtstart, dtstartProp ?? null, fallbackTz);
  const dtendProp = comp.getFirstProperty("dtend");
  const dtend = dtendProp?.getFirstValue();
  let end: Local;
  if (isTime(dtend)) {
    end = toLocal(dtend, dtendProp ?? null, fallbackTz);
    end = { ...end, value: inZone(end, start.tz), tz: start.tz };
  } else {
    const dur = comp.getFirstPropertyValue("duration");
    if (dur instanceof ICAL.Duration) {
      const sec = dur.toSeconds();
      end = start.allDay
        ? { ...start, value: addDays(start.value, Math.max(1, Math.round(sec / 86_400))) }
        : { ...start, value: addSecondsToWall(start.value, sec) };
    } else {
      end = start.allDay ? { ...start, value: addDays(start.value, 1) } : { ...start };
    }
  }
  if (start.allDay && !end.allDay) end = { ...start, value: addDays(start.value, 1) };
  if (end.value < start.value) end = { ...start };
  return { start, end };
}

function registerTimezones(cal: IcalComponent) {
  for (const vtz of cal.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(vtz);
    } catch {
      // 잘못된 VTIMEZONE은 무시한다 (해당 시각은 UTC로 해석)
    }
  }
}

/**
 * iCalendar 문자열 → 일정 목록. 같은 UID의 마스터와 예외(RECURRENCE-ID)를 하나로 합친다.
 * VEVENT가 없거나 형식이 틀린 항목은 건너뛴다.
 */
export function parseIcs(text: string, fallbackTz: string): ParsedEvent[] {
  let cal: IcalComponent;
  try {
    cal = new ICAL.Component(ICAL.parse(text));
  } catch {
    return [];
  }
  const roots = cal.name === "vcalendar" ? [cal] : cal.getAllSubcomponents("vcalendar");
  const byUid = new Map<
    string,
    { master: ParsedEvent | null; overrides: Array<{ comp: IcalComponent; rid: Local }> }
  >();
  for (const root of roots) {
    registerTimezones(root);
    for (const ve of root.getAllSubcomponents("vevent")) {
      const uid = str(ve, "uid").trim();
      if (uid === "" || uid.length > 500) continue;
      const entry = byUid.get(uid) ?? { master: null, overrides: [] };
      byUid.set(uid, entry);
      const ridProp = ve.getFirstProperty("recurrence-id");
      const rid = ridProp?.getFirstValue();
      if (isTime(rid)) {
        entry.overrides.push({ comp: ve, rid: toLocal(rid, ridProp ?? null, fallbackTz) });
        continue;
      }
      const se = startEnd(ve, fallbackTz);
      if (se === null) continue;
      const rr = ve.getFirstPropertyValue("rrule");
      const exdates: string[] = [];
      for (const p of ve.getAllProperties("exdate")) {
        for (const v of p.getValues()) {
          if (isTime(v)) exdates.push(inZone(toLocal(v, p, fallbackTz), se.start.tz));
        }
      }
      const lm = ve.getFirstPropertyValue("last-modified") ?? ve.getFirstPropertyValue("dtstamp");
      entry.master = {
        uid,
        summary: str(ve, "summary"),
        description: str(ve, "description"),
        location: str(ve, "location"),
        allDay: se.start.allDay,
        start: se.start.value,
        end: se.end.value,
        tz: se.start.allDay ? "" : se.start.tz,
        rrule: rr instanceof ICAL.Recur ? rr.toString() : null,
        exdates,
        overrides: [],
        reminders: reminders(ve),
        status: status(ve),
        attendees: attendees(ve),
        updatedAt: isTime(lm) ? lm.toJSDate().toISOString() : new Date(0).toISOString(),
      };
    }
  }

  const out: ParsedEvent[] = [];
  for (const [uid, entry] of byUid) {
    const master = entry.master;
    if (master === null) {
      // 마스터 없이 예외만 있는 경우(초대받은 한 회차 등): 각 예외를 단일 일정으로
      for (const o of entry.overrides) {
        const se = startEnd(o.comp, fallbackTz);
        if (se === null) continue;
        out.push({
          uid: `${uid}#${o.rid.value}`,
          summary: str(o.comp, "summary"),
          description: str(o.comp, "description"),
          location: str(o.comp, "location"),
          allDay: se.start.allDay,
          start: se.start.value,
          end: se.end.value,
          tz: se.start.allDay ? "" : se.start.tz,
          rrule: null,
          exdates: [],
          overrides: [],
          reminders: reminders(o.comp),
          status: status(o.comp),
          attendees: attendees(o.comp),
          updatedAt: new Date(0).toISOString(),
        });
      }
      continue;
    }
    for (const o of entry.overrides) {
      const recurrenceId = inZone(o.rid, master.tz);
      const se = startEnd(o.comp, master.tz || fallbackTz);
      const ov: Override = { recurrenceId, cancelled: status(o.comp) === "cancelled" };
      if (se !== null) {
        ov.start = master.allDay ? se.start.value : inZone(se.start, master.tz);
        ov.end = master.allDay ? se.end.value : inZone(se.end, master.tz);
      }
      ov.summary = str(o.comp, "summary");
      ov.description = str(o.comp, "description");
      ov.location = str(o.comp, "location");
      master.overrides.push(ov);
    }
    out.push(master);
  }
  return out;
}

// ── 쓰기 ──────────────────────────────────────────────────

export function escapeText(s: string): string {
  return s
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r\n|\r|\n/g, "\\n");
}

function basic(value: string): string {
  return value.replaceAll("-", "").replaceAll(":", "");
}

function dtLine(name: string, value: string, tz: string, allDay: boolean): string {
  if (allDay) return `${name};VALUE=DATE:${basic(value.slice(0, 10))}`;
  if (tz === "UTC") return `${name}:${basic(value)}Z`;
  return `${name};TZID=${tz}:${basic(value)}`;
}

function alarmLines(minutes: number[]): string[] {
  return minutes.flatMap((m) => [
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Reminder",
    `TRIGGER:-PT${Math.max(0, Math.round(m))}M`,
    "END:VALARM",
  ]);
}

function stamp(now: Date): string {
  return `${now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15)}Z`;
}

/** 마스터 VEVENT의 관리 대상 속성 줄 (UID 제외) */
function masterLines(
  e: EventDraft & { exdates: string[]; status?: CalEvent["status"] },
  now: Date,
): string[] {
  const lines = [
    `DTSTAMP:${stamp(now)}`,
    `LAST-MODIFIED:${stamp(now)}`,
    dtLine("DTSTART", e.start, e.tz, e.allDay),
    dtLine("DTEND", e.end, e.tz, e.allDay),
    `SUMMARY:${escapeText(e.summary)}`,
  ];
  if (e.description !== "") lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.location !== "") lines.push(`LOCATION:${escapeText(e.location)}`);
  if (e.rrule !== null) {
    lines.push(`RRULE:${e.rrule}`);
    for (const x of e.exdates) lines.push(dtLine("EXDATE", x, e.tz, e.allDay));
  }
  if (e.status !== undefined && e.status !== "confirmed")
    lines.push(`STATUS:${e.status.toUpperCase()}`);
  return lines;
}

function overrideLines(uid: string, master: EventDraft, o: Override, now: Date): string[] {
  const start = o.start ?? o.recurrenceId;
  const end =
    o.end ??
    (master.allDay
      ? addDays(start, Math.max(1, Math.round(wallDiffSeconds(master.start, master.end) / 86_400)))
      : addSecondsToWall(start, wallDiffSeconds(master.start, master.end)));
  const lines = [
    "BEGIN:VEVENT",
    `UID:${escapeText(uid)}`,
    `DTSTAMP:${stamp(now)}`,
    dtLine("RECURRENCE-ID", o.recurrenceId, master.tz, master.allDay),
    dtLine("DTSTART", start, master.tz, master.allDay),
    dtLine("DTEND", end, master.tz, master.allDay),
    `SUMMARY:${escapeText(o.summary ?? master.summary)}`,
  ];
  if ((o.description ?? master.description) !== "")
    lines.push(`DESCRIPTION:${escapeText(o.description ?? master.description)}`);
  if ((o.location ?? master.location) !== "")
    lines.push(`LOCATION:${escapeText(o.location ?? master.location)}`);
  if (o.cancelled) lines.push("STATUS:CANCELLED");
  lines.push("END:VEVENT");
  return lines;
}

/** 새 iCalendar 객체 */
export function buildIcs(
  uid: string,
  e: EventDraft & { exdates: string[]; overrides: Override[] },
  now = new Date(),
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${escapeText(uid)}`,
    `CREATED:${stamp(now)}`,
    ...masterLines(e, now),
    "SEQUENCE:0",
    ...alarmLines(e.reminders),
    "END:VEVENT",
    ...(e.rrule === null ? [] : e.overrides.flatMap((o) => overrideLines(uid, e, o, now))),
    "END:VCALENDAR",
  ];
  // ical.js로 한 번 읽고 다시 써서 줄 접기(75옥텟)와 형식을 맞춘다
  return new ICAL.Component(ICAL.parse(`${lines.join("\r\n")}\r\n`)).toString();
}

/** 관리하는 속성 (원본을 고칠 때 새 값으로 바꾸는 것) */
const MANAGED = new Set([
  "dtstamp",
  "last-modified",
  "dtstart",
  "dtend",
  "duration",
  "summary",
  "description",
  "location",
  "rrule",
  "exdate",
  "status",
  "sequence",
]);

/**
 * 원본 iCalendar의 마스터 VEVENT를 고친다. 모르는 속성(ATTENDEE, ORGANIZER, X-*, CATEGORIES 등)은 그대로 두고,
 * 예외 VEVENT는 모델 값으로 다시 만든다. 원본을 읽을 수 없으면 새로 만든다.
 */
export function updateIcs(
  raw: string | null,
  uid: string,
  e: EventDraft & { exdates: string[]; overrides: Override[] },
  now = new Date(),
): string {
  if (raw === null) return buildIcs(uid, e, now);
  let cal: IcalComponent;
  try {
    cal = new ICAL.Component(ICAL.parse(raw));
  } catch {
    return buildIcs(uid, e, now);
  }
  const vevents = cal.getAllSubcomponents("vevent").filter((v) => str(v, "uid") === uid);
  const master = vevents.find((v) => !v.hasProperty("recurrence-id"));
  if (master === undefined) return buildIcs(uid, e, now);
  const fresh = new ICAL.Component(
    ICAL.parse(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        `UID:${escapeText(uid)}`,
        ...masterLines(e, now),
        ...alarmLines(e.reminders),
        "END:VEVENT",
        ...(e.rrule === null ? [] : e.overrides.flatMap((o) => overrideLines(uid, e, o, now))),
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    ),
  );
  const freshMaster = fresh
    .getAllSubcomponents("vevent")
    .find((v) => !v.hasProperty("recurrence-id"));
  if (freshMaster === undefined) return buildIcs(uid, e, now);
  const seqVal = master.getFirstPropertyValue("sequence");
  const seq = typeof seqVal === "number" ? seqVal : Number(seqVal ?? 0) || 0;
  for (const p of master.getAllProperties()) {
    if (p.name !== "uid" && !MANAGED.has(p.name))
      freshMaster.addProperty(new ICAL.Property(p.toJSON()));
  }
  freshMaster.updatePropertyWithValue("sequence", seq + 1);
  for (const v of vevents) cal.removeSubcomponent(v);
  for (const v of fresh.getAllSubcomponents("vevent")) cal.addSubcomponent(v);
  return cal.toString();
}

/** ICAL에서 한 번에 검증: RRULE 문자열이 ical.js로 읽히는가 */
export function isValidRrule(rrule: string): boolean {
  try {
    const r = ICAL.Recur.fromString(rrule);
    return r.freq !== undefined && r.freq !== null;
  } catch {
    return false;
  }
}
