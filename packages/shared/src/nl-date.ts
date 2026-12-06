import { en as chronoEn } from "chrono-node";

// 자연어 일정 (T5.19, R11, ADR 028). "내일 오후 3시 치과" → { title: "치과", start: 내일 15:00 }.
// 스포트라이트와 할 일 빠른 추가(T10.8)가 같이 쓴다 (`@desk/shared/nl-date`, 10단계에서 apps/web에서 옮김).
// chrono-node 2.10.3(npm 최신)에는 한국어 로캘이 없어서 한국어는 자체 파서로 처리하고,
// 영어/숫자 표현("tomorrow 3pm", "Dec 25 18:00")은 chrono-node(en)로 처리한다.
// 시각은 브라우저(소유자) 시간대의 벽시계 시각으로 돌려준다.

export interface ParsedEvent {
  title: string;
  allDay: boolean;
  /** 종일: `YYYY-MM-DD`, 시간 일정: `YYYY-MM-DDTHH:mm` */
  start: string;
  /** 종일: 다음 날(배타적), 시간 일정: 1시간 뒤 */
  end: string;
  /** 날짜/시간으로 알아본 부분 */
  matched: string[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const dateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const wallStr = (d: Date) => `${dateStr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

function addDays(d: Date, n: number): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

function validDate(y: number, m: number, d: number): Date | null {
  const x = new Date(y, m - 1, d);
  return x.getFullYear() === y && x.getMonth() === m - 1 && x.getDate() === d ? x : null;
}

const WEEKDAYS = "일월화수목금토";
const NUM_WORDS: Record<string, number> = {
  한: 1,
  두: 2,
  세: 3,
  네: 4,
  다섯: 5,
  여섯: 6,
  일곱: 7,
  여덟: 8,
  아홉: 9,
  열: 10,
  열한: 11,
  열두: 12,
};
const HOUR = "(\\d{1,2}|열한|열두|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)";
/** 뒤에 붙는 조사 (지운다) */
const TAIL = "(?:\\s*(?:에는|에|부터|까지))?(?=\\s|$|[,.])";

interface State {
  text: string;
  matched: string[];
  date: Date | null;
  time: { h: number; m: number } | null;
  /** 시각까지 정해진 상대 표현 (N시간 후) */
  instant: Date | null;
}

/** 패턴이 맞으면 그 부분을 지우고 fn을 부른다 */
function take(s: State, re: RegExp, fn: (m: RegExpExecArray) => boolean): void {
  const m = re.exec(s.text);
  if (m === null) return;
  if (!fn(m)) return;
  s.matched.push(m[0].trim());
  s.text = `${s.text.slice(0, m.index)} ${s.text.slice(m.index + m[0].length)}`;
}

function parseDate(s: State, now: Date): void {
  const today = addDays(now, 0);
  const rules: Array<[RegExp, (m: RegExpExecArray) => Date | null]> = [
    [
      new RegExp(`(\\d{4})\\s*년\\s*(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일${TAIL}`),
      (m) => validDate(Number(m[1]), Number(m[2]), Number(m[3])),
    ],
    [
      new RegExp(`(?<![\\d-])(\\d{4})-(\\d{1,2})-(\\d{1,2})${TAIL}`),
      (m) => validDate(Number(m[1]), Number(m[2]), Number(m[3])),
    ],
    [
      new RegExp(`(?<![\\d/])(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일${TAIL}`),
      (m) => {
        const d = validDate(today.getFullYear(), Number(m[1]), Number(m[2]));
        if (d === null) return null;
        return d < today ? validDate(today.getFullYear() + 1, Number(m[1]), Number(m[2])) : d;
      },
    ],
    [
      new RegExp(`(?<![\\d/])(\\d{1,2})/(\\d{1,2})(?![\\d/])${TAIL}`),
      (m) => {
        const d = validDate(today.getFullYear(), Number(m[1]), Number(m[2]));
        if (d === null) return null;
        return d < today ? validDate(today.getFullYear() + 1, Number(m[1]), Number(m[2])) : d;
      },
    ],
    [
      new RegExp(`(다음|담|이번)\\s*달\\s*(\\d{1,2})\\s*일${TAIL}`),
      (m) => {
        const add = m[1] === "이번" ? 0 : 1;
        const base = new Date(today.getFullYear(), today.getMonth() + add, 1);
        return validDate(base.getFullYear(), base.getMonth() + 1, Number(m[2]));
      },
    ],
    [new RegExp(`(\\d{1,3})\\s*일\\s*(?:후|뒤)${TAIL}`), (m) => addDays(today, Number(m[1]))],
    [new RegExp(`(\\d{1,2})\\s*주\\s*(?:후|뒤)${TAIL}`), (m) => addDays(today, Number(m[1]) * 7)],
    [
      new RegExp(`(?:(이번|다음|담|다다음)\\s*주\\s*)?([${WEEKDAYS}])요일${TAIL}`),
      (m) => {
        const target = WEEKDAYS.indexOf(m[2] ?? "");
        const dow = today.getDay();
        if (m[1] === undefined) return addDays(today, (target - dow + 7) % 7);
        // 주는 월요일부터 (월=0 … 일=6)
        const mondayOffset = (dow + 6) % 7;
        const weeks = m[1] === "이번" ? 0 : m[1] === "다다음" ? 2 : 1;
        return addDays(today, -mondayOffset + weeks * 7 + ((target + 6) % 7));
      },
    ],
    [
      new RegExp(`(오늘|금일|내일|낼|명일|모레|글피)${TAIL}`),
      (m) =>
        addDays(
          today,
          { 오늘: 0, 금일: 0, 내일: 1, 낼: 1, 명일: 1, 모레: 2, 글피: 3 }[m[1] ?? ""] ?? 0,
        ),
    ],
  ];
  for (const [re, fn] of rules) {
    if (s.date !== null) return;
    take(s, re, (m) => {
      const d = fn(m);
      if (d !== null) s.date = d;
      return d !== null;
    });
  }
}

function hourOf(word: string): number {
  return /^\d+$/.test(word) ? Number(word) : (NUM_WORDS[word] ?? -1);
}

function applyPeriod(period: string | undefined, h: number): number {
  if (period === "오후" || period === "저녁" || period === "밤") return h < 12 ? h + 12 : h;
  if (period === "점심") return h <= 5 ? h + 12 : h;
  if (period === "오전" || period === "아침" || period === "새벽") return h === 12 ? 0 : h;
  // 오전/오후가 없으면 1~6시는 오후로 본다 ("3시 회의" → 15:00)
  return h >= 1 && h <= 6 ? h + 12 : h;
}

function parseTime(s: State, now: Date): void {
  take(s, new RegExp(`(\\d{1,2})\\s*시간\\s*(?:후|뒤)${TAIL}`), (m) => {
    s.instant = new Date(now.getTime() + Number(m[1]) * 3_600_000);
    return true;
  });
  if (s.instant !== null) return;
  take(s, new RegExp(`(\\d{1,3})\\s*분\\s*(?:후|뒤)${TAIL}`), (m) => {
    s.instant = new Date(now.getTime() + Number(m[1]) * 60_000);
    return true;
  });
  if (s.instant !== null) return;
  const period = "(오전|오후|아침|점심|저녁|밤|새벽)";
  take(
    s,
    new RegExp(`(?:${period}\\s*)?${HOUR}\\s*시(?:\\s*(\\d{1,2})\\s*분|\\s*(반))?${TAIL}`),
    (m) => {
      const h = hourOf(m[2] ?? "");
      const min = m[4] === "반" ? 30 : Number(m[3] ?? 0);
      if (h < 0 || h > 24 || min > 59) return false;
      s.time = { h: applyPeriod(m[1], h) % 24, m: min };
      return true;
    },
  );
  if (s.time !== null) return;
  take(s, new RegExp(`(?:${period}\\s*)?(?<![\\d:])(\\d{1,2}):(\\d{2})(?![\\d:])${TAIL}`), (m) => {
    const h = Number(m[2]);
    const min = Number(m[3]);
    if (h > 23 || min > 59) return false;
    s.time = { h: m[1] === undefined ? h : applyPeriod(m[1], h) % 24, m: min };
    return true;
  });
  if (s.time !== null) return;
  take(s, new RegExp(`(정오|자정)${TAIL}`), (m) => {
    s.time = { h: m[1] === "정오" ? 12 : 0, m: 0 };
    return true;
  });
  if (s.time !== null) return;
  // 시각 없이 때만 말한 경우의 기본값
  take(s, new RegExp(`(아침|점심|저녁)${TAIL}`), (m) => {
    s.time = { h: { 아침: 8, 점심: 12, 저녁: 19 }[m[1] ?? ""] ?? 9, m: 0 };
    return true;
  });
}

function cleanTitle(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:\-–]+|[\s,.:\-–]+$/g, "")
    .trim();
}

function build(s: State, now: Date): ParsedEvent | null {
  const title = cleanTitle(s.text) || "새 일정";
  if (s.instant !== null) {
    const end = new Date(s.instant.getTime() + 3_600_000);
    return {
      title,
      allDay: false,
      start: wallStr(s.instant),
      end: wallStr(end),
      matched: s.matched,
    };
  }
  if (s.date === null && s.time === null) return null;
  if (s.time === null) {
    const d = s.date ?? addDays(now, 0);
    return {
      title,
      allDay: true,
      start: dateStr(d),
      end: dateStr(addDays(d, 1)),
      matched: s.matched,
    };
  }
  let day = s.date ?? addDays(now, 0);
  let start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), s.time.h, s.time.m);
  // 날짜 없이 시각만 말했는데 이미 지났으면 내일
  if (s.date === null && start.getTime() <= now.getTime()) {
    day = addDays(day, 1);
    start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), s.time.h, s.time.m);
  }
  const end = new Date(start.getTime() + 3_600_000);
  return { title, allDay: false, start: wallStr(start), end: wallStr(end), matched: s.matched };
}

/** 한국어 날짜/시간 표현을 찾는다. 없으면 null */
export function parseKoreanEvent(input: string, now = new Date()): ParsedEvent | null {
  const s: State = {
    text: ` ${input.normalize("NFC")} `,
    matched: [],
    date: null,
    time: null,
    instant: null,
  };
  parseDate(s, now);
  parseTime(s, now);
  return build(s, now);
}

/** 영어/숫자 표현 (chrono-node en) */
export function parseEnglishEvent(input: string, now = new Date()): ParsedEvent | null {
  const [r] = chronoEn.parse(input, now, { forwardDate: true });
  if (r === undefined) return null;
  const title =
    cleanTitle(`${input.slice(0, r.index)} ${input.slice(r.index + r.text.length)}`) || "새 일정";
  const start = r.start.date();
  const timed = r.start.isCertain("hour");
  if (!timed) {
    return {
      title,
      allDay: true,
      start: dateStr(start),
      end: dateStr(addDays(start, 1)),
      matched: [r.text],
    };
  }
  const end = r.end?.date() ?? new Date(start.getTime() + 3_600_000);
  return { title, allDay: false, start: wallStr(start), end: wallStr(end), matched: [r.text] };
}

export function parseNaturalEvent(input: string, now = new Date()): ParsedEvent | null {
  const text = input.trim();
  if (text === "" || text.length > 200) return null;
  return /[\uac00-\ud7a3]/.test(text) ? parseKoreanEvent(text, now) : parseEnglishEvent(text, now);
}
