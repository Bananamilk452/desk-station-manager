import { CronExpressionParser } from "cron-parser";
import type { ScheduleConfig } from "@desk/shared";

// 스케줄 트리거 (SPEC 7.20, T12.4, ADR 050, R23). 간단 편집기(매일/평일/매주 + 시각)는 cron 식으로 바꾸고,
// pg-boss 일정(`schedule(name, cron, data, { tz, key })`)에 규칙마다 key를 달아 등록한다.
// pg-boss와 같은 cron-parser로 검사하고 다음 실행 시각을 계산한다 (시간대/DST 처리가 같다).

export class ScheduleError extends Error {
  override name = "ScheduleError";
}

/** 5필드 cron만 받는다 (초 단위는 pg-boss 기본 정밀도인 분 단위와 맞지 않는다) */
const FIELD_RE = /^[0-9*,/\-LW#?A-Za-z]+$/;

export function isValidTimeZone(tz: string): boolean {
  if (tz === "" || tz.length > 64) return false;
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return f.resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

/** 설정 → cron 식 */
export function toCron(c: ScheduleConfig): string {
  if (c.mode === "cron") {
    const expr = c.cron.trim().replace(/\s+/g, " ");
    const fields = expr.split(" ");
    if (fields.length !== 5 || !fields.every((f) => FIELD_RE.test(f)))
      throw new ScheduleError("cron 식은 '분 시 일 월 요일' 다섯 칸이어야 합니다");
    return expr;
  }
  const [hh, mm] = c.time.split(":");
  const h = Number(hh);
  const m = Number(mm);
  if (c.frequency === "daily") return `${m} ${h} * * *`;
  if (c.frequency === "weekdays") return `${m} ${h} * * 1-5`;
  const days = [...new Set(c.weekdays)].toSorted((a, b) => a - b);
  if (days.length === 0) throw new ScheduleError("매주 실행할 요일을 하나 이상 고르세요");
  return `${m} ${h} * * ${days.join(",")}`;
}

/** cron 식 검사 + 다음 실행 시각 n개 */
export function nextRuns(cron: string, tz: string, from: Date, count = 3): Date[] {
  if (!isValidTimeZone(tz)) throw new ScheduleError(`알 수 없는 시간대입니다: ${tz}`);
  try {
    const it = CronExpressionParser.parse(cron, { tz, currentDate: from });
    return it.take(count).map((d) => d.toDate());
  } catch (err) {
    throw new ScheduleError(
      `cron 식이 올바르지 않습니다: ${err instanceof Error ? err.message.slice(0, 120) : ""}`,
    );
  }
}

export function describeSchedule(c: ScheduleConfig, tz: string): string {
  if (c.mode === "cron") return `cron ${c.cron} (${tz})`;
  const names = ["일", "월", "화", "수", "목", "금", "토"];
  const when =
    c.frequency === "daily"
      ? "매일"
      : c.frequency === "weekdays"
        ? "평일"
        : `매주 ${c.weekdays.map((d) => names[d] ?? "").join("·")}`;
  return `${when} ${c.time} (${tz})`;
}
