// 시간대 계산 (ADR 019). 일정은 "그 시간대의 벽시계 시각 + IANA 시간대"로 저장하고, 화면/리마인더용 UTC는
// Intl로 계산한다. 반복 일정은 벽시계 기준으로 펼치므로 일광절약시간 전환에도 시각이 유지된다.

/** `YYYY-MM-DDTHH:mm:ss` (시간대 없는 벽시계 시각) */
export const WALL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
/** `YYYY-MM-DD` */
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface Wall {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

const p2 = (n: number) => String(n).padStart(2, "0");

export function wallToString(w: Wall): string {
  return `${String(w.y).padStart(4, "0")}-${p2(w.m)}-${p2(w.d)}T${p2(w.h)}:${p2(w.mi)}:${p2(w.s)}`;
}

export function dateToString(w: Pick<Wall, "y" | "m" | "d">): string {
  return `${String(w.y).padStart(4, "0")}-${p2(w.m)}-${p2(w.d)}`;
}

export function parseWall(s: string): Wall {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m === null) throw new Error(`시각 형식 오류: ${s.slice(0, 40)}`);
  return {
    y: Number(m[1]),
    m: Number(m[2]),
    d: Number(m[3]),
    h: Number(m[4] ?? 0),
    mi: Number(m[5] ?? 0),
    s: Number(m[6] ?? 0),
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function isValidTimeZone(tz: string): boolean {
  if (tz === "" || tz.length > 64) return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** UTC 시각 → 그 시간대의 벽시계 */
export function utcToWall(utcMs: number, tz: string): Wall {
  const parts = formatter(tz).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return {
    y: get("year"),
    m: get("month"),
    d: get("day"),
    h: get("hour") % 24,
    mi: get("minute"),
    s: get("second"),
  };
}

function wallAsUtcMs(w: Wall): number {
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
}

/** 그 시간대의 UTC 오프셋 (ms) */
export function offsetMs(utcMs: number, tz: string): number {
  return wallAsUtcMs(utcToWall(utcMs, tz)) - Math.floor(utcMs / 1000) * 1000;
}

/**
 * 벽시계 → UTC. 일광절약시간으로 없는 시각(봄 전환의 빈 시간)은 앞으로 밀고,
 * 두 번 있는 시각(가을 전환)은 이른 쪽을 고른다.
 */
export function wallToUtc(w: Wall, tz: string): number {
  if (tz === "UTC" || tz === "Etc/UTC") return wallAsUtcMs(w);
  const target = wallAsUtcMs(w);
  const before = offsetMs(target - 86_400_000, tz);
  const after = offsetMs(target + 86_400_000, tz);
  const valid = [...new Set([target - before, target - after])].filter(
    (c) => wallAsUtcMs(utcToWall(c, tz)) === target,
  );
  if (valid.length > 0) return Math.min(...valid);
  // 없는 시각: 전환 전 오프셋으로 해석하면 그만큼 뒤로 밀린다 (02:30 → 03:30)
  return target - before;
}

export function addDays(date: string, days: number): string {
  const w = parseWall(date);
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + days));
  return dateToString({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
}

/** 벽시계 문자열 두 개의 차이 (초). 시간대와 무관한 "명목" 길이 */
export function wallDiffSeconds(a: string, b: string): number {
  return (wallAsUtcMs(parseWall(b)) - wallAsUtcMs(parseWall(a))) / 1000;
}

export function addSecondsToWall(wall: string, seconds: number): string {
  const t = new Date(wallAsUtcMs(parseWall(wall)) + seconds * 1000);
  return wallToString({
    y: t.getUTCFullYear(),
    m: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
    s: t.getUTCSeconds(),
  });
}

/** 일정 시각(벽시계 또는 날짜) → UTC ms. 종일 일정은 표시 시간대의 자정 */
export function toUtcMs(value: string, tz: string): number {
  return wallToUtc(parseWall(value), tz);
}

/** RFC 3339 (`2026-12-03T10:00:00+09:00`, `…Z`) → 벽시계 (주어진 시간대) */
export function rfc3339ToWall(value: string, tz: string): string {
  // 오프셋이 없으면 이미 그 시간대의 벽시계다 (Date.parse는 서버 지역 시간으로 읽어 버린다)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value))
    return wallToString(parseWall(value.slice(0, 19)));
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`시각 형식 오류: ${value.slice(0, 40)}`);
  return wallToString(utcToWall(ms, tz));
}

/** UTC ms → `2026-12-03T01:00:00Z` (초 단위) */
export function isoUtc(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}
