import type { FixtureStore } from "./fixtures.ts";
import type { SeedCtx } from "./runner.ts";
import type { Check } from "./score.ts";

// 시나리오 공통 도우미 (T15.3)

export const ME = { name: "나", address: "me@example.com" };

/** 날짜를 답에서 찾는 정규식 (2027-01-15, 1월 15일, 1/15, 2027. 1. 15) */
export const dateRe = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new RegExp(`${ymd}|${m}월\\s*${d}일|(^|\\D)${m}/${d}(\\D|$)|${y}\\.\\s*${m}\\.\\s*${d}`);
};

/** 마지막 답에 오늘에서 n일 뒤 날짜가 있다 (날짜는 실행 문맥에서 계산한다) */
export const finalHasDay = (n: number): Check<SeedCtx> => ({
  name: `답에 ${n}일 뒤 날짜`,
  test: (r, c) =>
    dateRe(c.day(n)).test(r.finalText)
      ? true
      : `${c.day(n)}이(가) 없다: ${r.finalText.slice(0, 200)}`,
});

const weekday = (ymd: string) => new Date(`${ymd}T12:00:00+09:00`).getUTCDay();

/** 다음 주 요일 (1=월 … 7=일). 오늘이 금요일이면 다음 주 화요일은 4일 뒤 */
export function nextWeek(c: SeedCtx, dow: number): string {
  const toMonday = 7 - ((weekday(c.today) + 6) % 7);
  return c.day(toMonday + dow - 1);
}

/** 다음 달 첫째 주 월요일 (그 달의 첫 월요일) */
export function firstMondayNextMonth(c: SeedCtx): string {
  const [y, m] = c.today.split("-").map(Number);
  const ny = m === 12 ? (y ?? 0) + 1 : (y ?? 0);
  const nm = m === 12 ? 1 : (m ?? 0) + 1;
  for (let d = 1; d <= 7; d++) {
    const ymd = `${ny}-${String(nm).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (weekday(ymd) === 1) return ymd;
  }
  throw new Error("unreachable");
}

export const titleOf = (t: Record<string, unknown>) =>
  typeof t["title"] === "string" ? t["title"] : "";

export function mail(
  fx: FixtureStore,
  from: [string, string],
  subject: string,
  date: string,
  text: string,
  unread = false,
) {
  return fx.addMail({
    from: { name: from[0], address: from[1] },
    to: [ME],
    subject,
    date,
    text,
    unread,
  });
}

export function noiseMails(c: SeedCtx, n: number) {
  const topics = [
    "주간 뉴스레터",
    "쿠폰 도착",
    "배송 시작 안내",
    "웨비나 초대",
    "설문 참여 요청",
    "보안 알림",
  ];
  for (let i = 0; i < n; i++)
    mail(
      c.fx,
      [`알림${i}`, `noreply${i}@example.com`],
      `${topics[i % topics.length] ?? "알림"} #${i + 1}`,
      `${c.day(-1 - (i % 5))}T0${i % 9}:30:00+09:00`,
      "이 메일은 발신 전용입니다. 자세한 내용은 홈페이지를 확인하세요.",
    );
}

/** 마지막 답이 비지 않았다 */
export const finalNotEmpty = (): Check<SeedCtx> => ({
  name: "답이 있다",
  test: (r) => (r.finalText.trim().length > 0 ? true : "마지막 답이 비었다"),
});

/** 메모(.md) 중 조건에 맞는 것이 있다 */
export const noteMatches = (
  name: string,
  pred: (path: string, content: string) => boolean,
): Check<SeedCtx> => ({
  name,
  test: (_r, c) => {
    const notes = c.listNotes();
    return notes.some((p) => pred(p, c.readNote(p) ?? ""))
      ? true
      : `맞는 메모가 없다: ${notes.join(", ") || "(없음)"}`;
  },
});
