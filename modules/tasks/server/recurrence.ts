import ICAL from "ical.js";

// 반복 할 일 (T10.4, ADR 043). 캘린더와 같이 ical.js `Recur`로 계산한다 (ADR 019).
// 시각은 시간대 없는 벽시계(floating)로 돌린다. UTC는 서비스가 할 일 시간대로 바꾸므로 일광절약시간 전환에도
// "매일 09:00"은 09:00으로 남는다.

export interface DueValue {
  /** `YYYY-MM-DD` */
  date: string;
  /** `HH:mm`. 없으면 날짜만 */
  time: string | null;
}

const MAX_ITERATIONS = 10_000;
const p2 = (n: number) => String(n).padStart(2, "0");

export class RecurrenceError extends Error {
  override name = "RecurrenceError";
}

/** RRULE을 ical.js로 해석해 본다. 지원하지 않거나 틀린 규칙이면 RecurrenceError */
export function parseRrule(rrule: string): ICAL.Recur {
  let recur: ICAL.Recur;
  try {
    recur = ICAL.Recur.fromString(rrule);
  } catch {
    throw new RecurrenceError("반복 규칙(RRULE)을 해석할 수 없습니다");
  }
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(recur.freq))
    throw new RecurrenceError("반복은 매일/매주/매월/매년만 쓸 수 있습니다");
  // ical.js는 0을 1로 바꿔 버리므로 원문으로 확인한다
  const raw = /(?:^|;)INTERVAL=(\d+)/i.exec(rrule)?.[1];
  const interval = raw === undefined ? 1 : Number(raw);
  if (interval < 1 || interval > 999) throw new RecurrenceError("반복 간격은 1~999입니다");
  return recur;
}

/** `YYYY-MM-DD` 또는 `YYYY-MM-DDTHH:mm` */
export function dueToWall(d: DueValue): string {
  return d.time === null ? d.date : `${d.date}T${d.time}`;
}

export function wallToDue(wall: string): DueValue {
  return { date: wall.slice(0, 10), time: wall.length > 10 ? wall.slice(11, 16) : null };
}

function toIcal(wall: string): ICAL.Time {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(wall);
  if (m === null) throw new RecurrenceError(`날짜 형식 오류: ${wall.slice(0, 20)}`);
  const timed = m[4] !== undefined;
  return ICAL.Time.fromData({
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: timed ? Number(m[4]) : 0,
    minute: timed ? Number(m[5]) : 0,
    second: 0,
    isDate: !timed,
  });
}

function fromIcal(t: ICAL.Time, timed: boolean): string {
  const date = `${String(t.year).padStart(4, "0")}-${p2(t.month)}-${p2(t.day)}`;
  return timed ? `${date}T${p2(t.hour)}:${p2(t.minute)}` : date;
}

/** dtstart부터 규칙을 돌려 `after`(벽시계 문자열)보다 뒤의 첫 회차. 없으면 null */
function firstAfter(recur: ICAL.Recur, dtstart: string, after: string): string | null {
  const timed = dtstart.length > 10;
  const it = recur.iterator(toIcal(dtstart));
  for (let n = 0; n < MAX_ITERATIONS; n++) {
    const t = it.next();
    if (t === null || t === undefined) return null;
    const wall = fromIcal(t, timed);
    if (wall > after) return wall;
  }
  return null;
}

export interface NextOccurrence {
  due: DueValue;
  /** 다음 회차에 저장할 규칙 (완료일 기준 + COUNT면 1 줄인 값) */
  rrule: string;
  seriesStart: string;
}

/**
 * 반복 할 일을 완료했을 때 다음 회차.
 * - `due`(마감일 기준): 첫 회차(`seriesStart`)부터 돌려 지금 마감보다 뒤의 첫 회차. COUNT/UNTIL이 그대로 지켜진다.
 * - `completed`(완료일 기준): 완료한 날(할 일 시간대)에 원래 시각을 붙인 것을 시작으로 다음 회차.
 *   COUNT는 회차를 만들 때마다 1씩 줄인다 (1이면 이번이 마지막).
 */
export function nextOccurrence(opts: {
  rrule: string;
  repeatFrom: "due" | "completed";
  seriesStart: string | null;
  current: DueValue;
  /** 완료한 날 (`YYYY-MM-DD`, 할 일 시간대) */
  completedOn: string;
}): NextOccurrence | null {
  const recur = parseRrule(opts.rrule);
  const currentWall = dueToWall(opts.current);
  if (opts.repeatFrom === "due") {
    const start = opts.seriesStart ?? currentWall;
    // 시각이 생기거나 없어지면 첫 회차를 지금 마감으로 다시 잡는다
    const anchor = start.length === currentWall.length ? start : currentWall;
    const next = firstAfter(recur, anchor, currentWall);
    if (next === null) return null;
    return { due: wallToDue(next), rrule: opts.rrule, seriesStart: anchor };
  }
  if (recur.count !== null && recur.count !== undefined && recur.count <= 1) return null;
  const base =
    opts.current.time === null ? opts.completedOn : `${opts.completedOn}T${opts.current.time}`;
  const next = firstAfter(recur, base, base);
  if (next === null) return null;
  let rrule = opts.rrule;
  if (recur.count !== null && recur.count !== undefined) {
    recur.count -= 1;
    rrule = recur.toString();
  }
  return { due: wallToDue(next), rrule, seriesStart: next };
}
