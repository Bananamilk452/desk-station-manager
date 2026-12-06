import ICAL from "ical.js";
import { normalizeVcards } from "./vcard21.ts";
import type { ContactInput } from "../shared/types.ts";

// vCard ↔ 내부 JSON (T3.25). 읽기는 ical.js(jCal), 쓰기는 vCard 3.0 (안드로이드/DAVx⁵ 호환이 가장 좋다).
// 원본을 고칠 때는 관리하지 않는 속성(PHOTO, X-*, CATEGORIES, 그룹 라벨 등)을 보존한다.

export interface ParsedCard {
  uid: string | null;
  contact: ContactInput;
  rev: string | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

interface JProp {
  name: string;
  params: Record<string, unknown>;
  values: unknown[];
}

function props(card: unknown[]): JProp[] {
  const list = card[1];
  if (!Array.isArray(list)) return [];
  return list.flatMap((p: unknown) => {
    if (!Array.isArray(p) || typeof p[0] !== "string") return [];
    return [{ name: p[0].toLowerCase(), params: isRecord(p[1]) ? p[1] : {}, values: p.slice(3) }];
  });
}

function text(v: unknown): string {
  // ical.js는 vCard 3의 `\;`를 풀지 않는다
  if (typeof v === "string") return v.replaceAll("\\;", ";");
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(" ");
  return "";
}

function parts(v: unknown, n: number): string[] {
  const arr = Array.isArray(v)
    ? v.map((x) => (Array.isArray(x) ? x.map(text).join(",") : text(x)))
    : [text(v)];
  while (arr.length < n) arr.push("");
  return arr.slice(0, n);
}

/** TYPE 파라미터 → 소문자 라벨 하나 (pref/internet/voice 같은 잡음은 뺀다) */
function typeOf(params: Record<string, unknown>): string {
  const raw = params["type"];
  const list = (Array.isArray(raw) ? raw : [raw])
    .flatMap((t) => (typeof t === "string" ? t.split(",") : []))
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t !== "" && !["pref", "internet", "voice", "x400"].includes(t));
  return list[0] ?? "";
}

function birthday(v: unknown): string | null {
  const s = text(v).trim();
  let m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  if (m !== null) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^--(\d{2})-?(\d{2})/.exec(s);
  if (m !== null) return `--${m[1]}-${m[2]}`;
  return null;
}

function parseOne(input: string): unknown[][] {
  let parsed: unknown;
  try {
    parsed = ICAL.parse(input);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  if (parsed[0] === "vcard") return [parsed];
  return parsed.filter((c): c is unknown[] => Array.isArray(c) && c[0] === "vcard");
}

/** 카드별로 파싱한다. 2.1 카드는 3.0으로 정리하고(T8.11), 깨진 카드 하나 때문에 전체를 버리지 않는다 */
function cards(input: string): unknown[][] {
  const split = normalizeVcards(input);
  if (split.length === 0) return parseOne(input);
  return split.flatMap(parseOne);
}

export function emptyContact(): ContactInput {
  return {
    fn: "",
    n: { family: "", given: "", additional: "", prefix: "", suffix: "" },
    nickname: "",
    org: "",
    title: "",
    emails: [],
    phones: [],
    addresses: [],
    birthday: null,
    note: "",
    urls: [],
  };
}

/** 이름 표시: FN이 없으면 N으로 만든다 (한국식은 성+이름 붙여 쓰기) */
export function displayName(
  c: Pick<ContactInput, "fn" | "n" | "org" | "emails" | "phones">,
): string {
  if (c.fn.trim() !== "") return c.fn.trim();
  const { family, given } = c.n;
  if (family !== "" || given !== "") {
    const hangul = /[\uac00-\ud7a3]/.test(family + given);
    return (hangul ? `${family}${given}` : `${given} ${family}`).trim();
  }
  return c.org || c.emails[0]?.value || c.phones[0]?.value || "";
}

/** vCard 텍스트(여러 장 가능) → 연락처 */
export function parseVcards(input: string): ParsedCard[] {
  const out: ParsedCard[] = [];
  for (const card of cards(input)) {
    const c = emptyContact();
    let uid: string | null = null;
    let rev: string | null = null;
    for (const p of props(card)) {
      const v = p.values[0];
      switch (p.name) {
        case "uid":
          uid = text(v).trim().slice(0, 500) || null;
          break;
        case "fn":
          c.fn = text(v).trim();
          break;
        case "n": {
          const [family = "", given = "", additional = "", prefix = "", suffix = ""] = parts(v, 5);
          c.n = { family, given, additional, prefix, suffix };
          break;
        }
        case "nickname":
          c.nickname = text(v);
          break;
        case "org":
          c.org = parts(v, 1)
            .concat(Array.isArray(v) ? v.slice(1).map(text) : [])
            .filter(Boolean)
            .join(" / ");
          break;
        case "title":
          c.title = text(v);
          break;
        case "email":
          if (text(v).trim() !== "")
            c.emails.push({ value: text(v).trim(), type: typeOf(p.params) });
          break;
        case "tel": {
          const value = text(v).replace(/^tel:/i, "").trim();
          if (value !== "") c.phones.push({ value, type: typeOf(p.params) });
          break;
        }
        case "adr": {
          const [, , street = "", locality = "", region = "", postalCode = "", country = ""] =
            parts(v, 7);
          if ([street, locality, region, postalCode, country].some((x) => x !== ""))
            c.addresses.push({
              type: typeOf(p.params),
              street,
              locality,
              region,
              postalCode,
              country,
            });
          break;
        }
        case "bday":
          c.birthday = birthday(v);
          break;
        case "note":
          c.note = text(v);
          break;
        case "url":
          if (text(v) !== "") c.urls.push(text(v));
          break;
        case "rev":
          rev = text(v) || null;
          break;
        default:
          break;
      }
    }
    if (c.fn === "") c.fn = displayName(c);
    if (c.fn === "" && c.emails.length === 0 && c.phones.length === 0) continue;
    out.push({ uid, contact: c, rev });
  }
  return out;
}

// ── 쓰기 ──────────────────────────────────────────────────

export function escapeValue(s: string): string {
  return s
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r\n|\r|\n/g, "\\n");
}

/** 75옥텟 줄 접기 (UTF-8 문자 중간에서 자르지 않는다) */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curLen = 0;
  for (const ch of line) {
    const len = enc.encode(ch).length;
    const limit = out.length === 0 ? 75 : 74;
    if (curLen + len > limit) {
      out.push(cur);
      cur = "";
      curLen = 0;
    }
    cur += ch;
    curLen += len;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const TYPE_RE = /^[a-z0-9-]{1,20}$/;

function typeParam(t: string): string {
  return TYPE_RE.test(t) ? `;TYPE=${t.toUpperCase()}` : "";
}

function stamp(now: Date): string {
  return `${now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15)}Z`;
}

/** 관리하는 속성 줄 (BEGIN/END/VERSION/UID 제외) */
function contactLines(c: ContactInput, now: Date): string[] {
  const lines = [
    `FN:${escapeValue(displayName(c))}`,
    `N:${[c.n.family, c.n.given, c.n.additional, c.n.prefix, c.n.suffix].map(escapeValue).join(";")}`,
  ];
  if (c.nickname !== "") lines.push(`NICKNAME:${escapeValue(c.nickname)}`);
  if (c.org !== "") lines.push(`ORG:${escapeValue(c.org)}`);
  if (c.title !== "") lines.push(`TITLE:${escapeValue(c.title)}`);
  for (const e of c.emails)
    if (e.value.trim() !== "")
      lines.push(`EMAIL;TYPE=INTERNET${typeParam(e.type)}:${escapeValue(e.value.trim())}`);
  for (const p of c.phones)
    if (p.value.trim() !== "") lines.push(`TEL${typeParam(p.type)}:${escapeValue(p.value.trim())}`);
  for (const a of c.addresses) {
    lines.push(
      `ADR${typeParam(a.type)}:;;${[a.street, a.locality, a.region, a.postalCode, a.country].map(escapeValue).join(";")}`,
    );
  }
  if (c.birthday !== null) lines.push(`BDAY:${c.birthday}`);
  if (c.note !== "") lines.push(`NOTE:${escapeValue(c.note)}`);
  for (const u of c.urls) lines.push(`URL:${escapeValue(u)}`);
  lines.push(`REV:${stamp(now)}`);
  return lines;
}

export function buildVcard(uid: string, c: ContactInput, now = new Date()): string {
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "PRODID:-//Desk Station//Contacts 1.0//KO",
    `UID:${escapeValue(uid)}`,
    ...contactLines(c, now),
    "END:VCARD",
  ];
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

const MANAGED = new Set([
  "version",
  "prodid",
  "fn",
  "n",
  "nickname",
  "org",
  "title",
  "email",
  "tel",
  "adr",
  "bday",
  "note",
  "url",
  "rev",
  "label",
]);

/** 접힌 줄을 편다 */
export function unfold(input: string): string[] {
  return input.replaceAll(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

/** 원본 vCard를 고친다. 관리하지 않는 속성은 그대로 두고 VERSION은 3.0으로 맞춘다. */
export function updateVcard(
  raw: string | null,
  uid: string,
  c: ContactInput,
  now = new Date(),
): string {
  if (raw === null) return buildVcard(uid, c, now);
  const lines = unfold(raw);
  const begin = lines.findIndex((l) => /^BEGIN:VCARD$/i.test(l.trim()));
  const end = lines.findIndex((l, i) => i > begin && /^END:VCARD$/i.test(l.trim()));
  if (begin < 0 || end < 0) return buildVcard(uid, c, now);
  const kept = lines.slice(begin + 1, end).filter((l) => {
    const name = /^(?:[A-Za-z0-9-]+\.)?([A-Za-z0-9-]+)[;:]/.exec(l)?.[1]?.toLowerCase();
    if (name === undefined) return false;
    // v4 전용 값이 섞이지 않게 관리 대상은 버리고, UID는 아래에서 다시 쓴다
    return !MANAGED.has(name) && name !== "uid";
  });
  const out = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "PRODID:-//Desk Station//Contacts 1.0//KO",
    `UID:${escapeValue(uid)}`,
    ...contactLines(c, now),
    ...kept,
    "END:VCARD",
  ];
  return `${out.map(foldLine).join("\r\n")}\r\n`;
}
