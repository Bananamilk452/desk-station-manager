import { parseNaturalEvent } from "@desk/shared/nl-date";

// 빠른 추가 (T10.8): "내일 오후 3시 보고서 제출 #업무 +분기보고 !높음 매주"
// - 자연어 마감은 ADR 028 파서(`@desk/shared/nl-date`), `#태그`, `+프로젝트`, `!우선순위`, 반복("매일", "매주 월요일", "평일").
// - 브라우저(소유자) 시간대 기준이다. 서버는 해석된 필드만 받는다.

export interface QuickAdd {
  title: string;
  tags: string[];
  projectName: string | null;
  priority: number | null;
  dueDate: string | null;
  dueTime: string | null;
  rrule: string | null;
  /** 알아본 부분 (미리보기용) */
  matched: string[];
}

const TOKEN = "[^\\s#,+!]+";
const PRIORITY_WORDS: Record<string, number> = {
  "1": 1,
  "2": 2,
  "3": 3,
  "4": 4,
  낮음: 1,
  보통: 2,
  높음: 3,
  긴급: 4,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

const pad = (n: number) => String(n).padStart(2, "0");
const dateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DAY_CODES: Record<string, string> = {
  월: "MO",
  화: "TU",
  수: "WE",
  목: "TH",
  금: "FR",
  토: "SA",
  일: "SU",
};

interface RepeatRule {
  re: RegExp;
  /** 일치한 부분 → RRULE. 날짜 해석에 필요한 부분(요일 등)은 지우지 않도록 `keep`을 돌려준다 */
  build: (m: RegExpExecArray) => { rrule: string; keep?: string };
}

const REPEATS: RepeatRule[] = [
  {
    re: /(?:^|\s)(\d{1,3})\s*일\s*마다(?=\s|$)/,
    build: (m) => ({ rrule: `FREQ=DAILY;INTERVAL=${m[1]}` }),
  },
  {
    re: /(?:^|\s)(\d{1,2})\s*주\s*마다(?=\s|$)/,
    build: (m) => ({ rrule: `FREQ=WEEKLY;INTERVAL=${m[1]}` }),
  },
  {
    re: /(?:^|\s)(\d{1,2})\s*개월\s*마다(?=\s|$)/,
    build: (m) => ({ rrule: `FREQ=MONTHLY;INTERVAL=${m[1]}` }),
  },
  {
    re: /(?:^|\s)(?:매일|날마다|every day|daily)(?=\s|$)/i,
    build: () => ({ rrule: "FREQ=DAILY" }),
  },
  {
    re: /(?:^|\s)(?:평일(?:마다)?|weekdays)(?=\s|$)/i,
    build: () => ({ rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" }),
  },
  { re: /(?:^|\s)주말(?:마다)?(?=\s|$)/, build: () => ({ rrule: "FREQ=WEEKLY;BYDAY=SA,SU" }) },
  {
    re: /(?:^|\s)(매주|격주)(?:\s+([월화수목금토일])요일)?(?=\s|$)/,
    build: (m) => {
      const interval = m[1] === "격주" ? ";INTERVAL=2" : "";
      const day = m[2] === undefined ? "" : `;BYDAY=${DAY_CODES[m[2]] ?? "MO"}`;
      return {
        rrule: `FREQ=WEEKLY${interval}${day}`,
        ...(m[2] === undefined ? {} : { keep: `${m[2]}요일` }),
      };
    },
  },
  { re: /(?:^|\s)(?:every week|weekly)(?=\s|$)/i, build: () => ({ rrule: "FREQ=WEEKLY" }) },
  {
    re: /(?:^|\s)(?:매달|매월|every month|monthly)(?=\s|$)/i,
    build: () => ({ rrule: "FREQ=MONTHLY" }),
  },
  {
    re: /(?:^|\s)(?:매년|해마다|every year|yearly)(?=\s|$)/i,
    build: () => ({ rrule: "FREQ=YEARLY" }),
  },
];

function strip(text: string, m: RegExpExecArray, keep = ""): string {
  return `${text.slice(0, m.index)} ${keep} ${text.slice(m.index + m[0].length)}`;
}

export function parseQuickAdd(input: string, now = new Date()): QuickAdd {
  let text = ` ${input.normalize("NFC")} `;
  const matched: string[] = [];
  const tags: string[] = [];

  for (const m of text.matchAll(new RegExp(`(?:^|\\s)#(${TOKEN})`, "g"))) {
    const t = m[1] ?? "";
    if (!tags.includes(t)) tags.push(t);
    matched.push(`#${t}`);
  }
  text = text.replace(new RegExp(`(?:^|\\s)#${TOKEN}`, "g"), " ");

  let projectName: string | null = null;
  const pm = new RegExp(`(?:^|\\s)\\+(${TOKEN})`).exec(text);
  if (pm !== null) {
    projectName = pm[1] ?? null;
    matched.push(`+${projectName ?? ""}`);
    text = strip(text, pm);
  }

  let priority: number | null = null;
  const bang = /(?:^|\s)(!{2,3})(?=\s|$)/.exec(text);
  const word = /(?:^|\s)!(1|2|3|4|낮음|보통|높음|긴급|low|medium|high|urgent)(?=\s|$)/i.exec(text);
  if (word !== null) {
    priority = PRIORITY_WORDS[(word[1] ?? "").toLowerCase()] ?? null;
    matched.push(word[0].trim());
    text = strip(text, word);
  } else if (bang !== null) {
    priority = (bang[1] ?? "").length === 3 ? 4 : 3;
    matched.push(bang[0].trim());
    text = strip(text, bang);
  }

  let rrule: string | null = null;
  for (const r of REPEATS) {
    const m = r.re.exec(text);
    if (m === null) continue;
    const b = r.build(m);
    rrule = b.rrule;
    matched.push(m[0].trim());
    text = strip(text, m, b.keep ?? "");
    break;
  }

  let dueDate: string | null = null;
  let dueTime: string | null = null;
  const ev = parseNaturalEvent(text.replace(/\s+/g, " ").trim(), now);
  if (ev !== null) {
    dueDate = ev.start.slice(0, 10);
    dueTime = ev.allDay ? null : ev.start.slice(11, 16);
    matched.push(...ev.matched);
    text = ev.title === "새 일정" ? "" : ev.title;
  }
  // 반복인데 날짜가 없으면 오늘부터
  if (rrule !== null && dueDate === null) dueDate = dateStr(now);

  const title = text.replace(/\s+/g, " ").trim();
  return { title, tags, projectName, priority, dueDate, dueTime, rrule, matched };
}

const RRULE_DAY_NAMES: Record<string, string> = {
  MO: "월",
  TU: "화",
  WE: "수",
  TH: "목",
  FR: "금",
  SA: "토",
  SU: "일",
};

/** 사람이 읽는 반복 설명 (자주 쓰는 형태만, 나머지는 RRULE 그대로) */
export function describeRrule(rrule: string): string {
  const parts = new Map<string, string>();
  for (const p of rrule.replace(/^RRULE:/i, "").split(";")) {
    const i = p.indexOf("=");
    if (i > 0) parts.set(p.slice(0, i), p.slice(i + 1));
  }
  const freq = parts.get("FREQ");
  const interval = Number(parts.get("INTERVAL") ?? "1");
  const unit = { DAILY: "일", WEEKLY: "주", MONTHLY: "개월", YEARLY: "년" }[freq ?? ""];
  if (unit === undefined) return rrule;
  const days = (parts.get("BYDAY") ?? "").split(",").filter((d) => d !== "");
  const weekdays =
    days.length === 5 && ["MO", "TU", "WE", "TH", "FR"].every((d) => days.includes(d));
  let text = interval > 1 ? `${interval}${unit}마다` : `매${unit === "개월" ? "월" : unit}`;
  if (weekdays && interval === 1) text = "평일마다";
  else if (days.length > 0) text += ` ${days.map((d) => RRULE_DAY_NAMES[d] ?? d).join("·")}요일`;
  const count = parts.get("COUNT");
  if (count !== undefined) text += ` (${count}회)`;
  const until = parts.get("UNTIL");
  if (until !== undefined)
    text += ` (${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}까지)`;
  return text;
}

/** 반복 프리셋 (상세 편집 화면) */
export const REPEAT_PRESETS: Array<{ label: string; rrule: string | null }> = [
  { label: "반복 안 함", rrule: null },
  { label: "매일", rrule: "FREQ=DAILY" },
  { label: "평일마다", rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" },
  { label: "매주", rrule: "FREQ=WEEKLY" },
  { label: "격주", rrule: "FREQ=WEEKLY;INTERVAL=2" },
  { label: "매월", rrule: "FREQ=MONTHLY" },
  { label: "매년", rrule: "FREQ=YEARLY" },
];
