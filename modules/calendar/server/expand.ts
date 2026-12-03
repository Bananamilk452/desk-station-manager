import ICAL from "ical.js";
import type { CalEvent, Override } from "./model.ts";
import {
  addDays,
  addSecondsToWall,
  dateToString,
  parseWall,
  toUtcMs,
  wallDiffSeconds,
  wallToString,
} from "./time.ts";

// 반복 일정 펼치기 (T3.15, ADR 019). RRULE은 시간대 없는(floating) ical.js 시각으로 돌려 벽시계 회차를 얻고,
// 각 회차를 일정 시간대 기준 UTC로 바꾼다. EXDATE는 빼고, RECURRENCE-ID 예외는 덮어쓴다.

export interface Instance {
  /** 반복 일정의 원래 회차 키. 단일 일정이면 null */
  recurrenceId: string | null;
  start: string;
  end: string;
  startMs: number;
  endMs: number;
  summary: string;
  description: string;
  location: string;
}

const MAX_ITERATIONS = 20_000;
const MAX_INSTANCES = 2_000;

/** 일정 시각 계산에 쓸 시간대: 종일 일정은 보는 사람의 시간대 */
export function eventZone(e: Pick<CalEvent, "allDay" | "tz">, displayTz: string): string {
  if (e.allDay) return displayTz;
  return e.tz === "" ? displayTz : e.tz;
}

function span(e: Pick<CalEvent, "allDay" | "start" | "end">): number {
  return wallDiffSeconds(e.start, e.end);
}

function endFor(e: Pick<CalEvent, "allDay" | "start" | "end">, start: string): string {
  const sec = span(e);
  return e.allDay
    ? addDays(start, Math.max(1, Math.round(sec / 86_400)))
    : addSecondsToWall(start, sec);
}

function instance(
  e: CalEvent,
  tz: string,
  recurrenceId: string | null,
  start: string,
  end: string,
  o?: Override,
): Instance {
  return {
    recurrenceId,
    start,
    end,
    startMs: toUtcMs(start, tz),
    endMs: toUtcMs(end, tz),
    summary: o?.summary ?? e.summary,
    description: o?.description ?? e.description,
    location: o?.location ?? e.location,
  };
}

/** [rangeStart, rangeEnd) 와 겹치는 회차 */
export function expand(
  e: CalEvent,
  rangeStartMs: number,
  rangeEndMs: number,
  displayTz: string,
): Instance[] {
  if (e.status === "cancelled") return [];
  const tz = eventZone(e, displayTz);
  const overlaps = (i: Instance) =>
    i.startMs < rangeEndMs &&
    (i.endMs > rangeStartMs || (i.endMs === i.startMs && i.startMs >= rangeStartMs));

  if (e.rrule === null) {
    const i = instance(e, tz, null, e.start, e.end);
    return overlaps(i) ? [i] : [];
  }

  let recur;
  try {
    recur = ICAL.Recur.fromString(e.rrule);
  } catch {
    const i = instance(e, tz, null, e.start, e.end);
    return overlaps(i) ? [i] : [];
  }
  const w = parseWall(e.start);
  const dtstart = ICAL.Time.fromData({
    year: w.y,
    month: w.m,
    day: w.d,
    hour: w.h,
    minute: w.mi,
    second: w.s,
    isDate: e.allDay,
  });
  const exdates = new Set(e.exdates.map((x) => (e.allDay ? x.slice(0, 10) : x)));
  const overrides = new Map(e.overrides.map((o) => [o.recurrenceId, o]));
  const emitted = new Set<string>();
  const out: Instance[] = [];
  const it = recur.iterator(dtstart);
  for (let n = 0; n < MAX_ITERATIONS && out.length < MAX_INSTANCES; n++) {
    const t = it.next();
    if (t === null || t === undefined) break;
    const key = e.allDay
      ? dateToString({ y: t.year, m: t.month, d: t.day })
      : wallToString({ y: t.year, m: t.month, d: t.day, h: t.hour, mi: t.minute, s: t.second });
    const startMs = toUtcMs(key, tz);
    // 원래 회차가 범위를 지나면 끝 (옮겨진 예외는 아래에서 따로 본다)
    if (startMs >= rangeEndMs) break;
    if (exdates.has(key)) continue;
    const o = overrides.get(key);
    if (o?.cancelled === true) {
      emitted.add(key);
      continue;
    }
    const start = o?.start ?? key;
    const i = instance(e, tz, key, start, o?.end ?? endFor(e, start), o);
    emitted.add(key);
    if (overlaps(i)) out.push(i);
  }
  // 범위 밖 회차를 범위 안으로 옮긴 예외
  for (const o of e.overrides) {
    if (
      o.cancelled ||
      emitted.has(o.recurrenceId) ||
      exdates.has(o.recurrenceId) ||
      o.start === undefined
    )
      continue;
    const i = instance(e, tz, o.recurrenceId, o.start, o.end ?? endFor(e, o.start), o);
    if (overlaps(i)) out.push(i);
  }
  return out.toSorted((a, b) => a.startMs - b.startMs);
}
