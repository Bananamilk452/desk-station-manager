import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import type { ContactInput } from "../shared/types.ts";
import { displayName } from "./vcard.ts";

// 정규화와 중복 감지 (T3.26, T3.32)

const COUNTRY_RE = /^[A-Z]{2}$/;

function isCountry(v: string): v is CountryCode {
  return COUNTRY_RE.test(v);
}

/** 전화번호 → E.164 (`+821012345678`). 번호로 볼 수 없으면 null */
export function toE164(value: string, defaultCountry: string): string | null {
  const country = isCountry(defaultCountry) ? defaultCountry : "KR";
  try {
    const p = parsePhoneNumberFromString(value, country);
    if (p === undefined || !p.isPossible()) return null;
    return p.number;
  } catch {
    return null;
  }
}

/** 보기 좋은 형식 (국내 번호면 국내식, 아니면 국제식) */
export function formatPhone(value: string, defaultCountry: string): string {
  const country = isCountry(defaultCountry) ? defaultCountry : "KR";
  try {
    const p = parsePhoneNumberFromString(value, country);
    if (p === undefined || !p.isPossible()) return value;
    return p.country === country ? p.formatNational() : p.formatInternational();
  } catch {
    return value;
  }
}

export function normalizeEmail(v: string): string {
  return v.trim().toLowerCase();
}

/** 이름 비교용: NFC, 소문자, 공백/점/하이픈 제거 */
export function normalizeName(v: string): string {
  return v
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(/[\s.\-_·]/g, "");
}

export type MatchReason = "phone" | "email" | "name";

export interface Keyed {
  phones: Set<string>;
  emails: Set<string>;
  name: string;
}

export function keysOf(c: ContactInput, country: string): Keyed {
  return {
    phones: new Set(
      c.phones
        .map((p) => toE164(p.value, country) ?? p.value.replaceAll(/\D/g, ""))
        .filter((x) => x.length >= 6),
    ),
    emails: new Set(c.emails.map((e) => normalizeEmail(e.value)).filter(Boolean)),
    name: normalizeName(displayName(c)),
  };
}

export function matchReasons(a: Keyed, b: Keyed): MatchReason[] {
  const out: MatchReason[] = [];
  if ([...a.phones].some((p) => b.phones.has(p))) out.push("phone");
  if ([...a.emails].some((e) => b.emails.has(e))) out.push("email");
  if (a.name !== "" && a.name === b.name) out.push("name");
  return out;
}

/** 강한 일치(전화/이메일)면 같은 사람으로 본다. 이름만 같으면 "비슷함"으로만 보여 준다. */
export function isStrong(reasons: MatchReason[]): boolean {
  return reasons.includes("phone") || reasons.includes("email");
}

function uniqBy<T>(list: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = key(x);
    if (k === "" || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function pick(a: string, b: string): string {
  return a.trim() !== "" ? a : b;
}

/** 두 연락처를 합친다: 목록은 합집합, 단일 값은 기존 값이 비었을 때만 채운다 */
export function mergeContacts(
  base: ContactInput,
  extra: ContactInput,
  country: string,
): ContactInput {
  return {
    fn: pick(base.fn, extra.fn),
    n: {
      family: pick(base.n.family, extra.n.family),
      given: pick(base.n.given, extra.n.given),
      additional: pick(base.n.additional, extra.n.additional),
      prefix: pick(base.n.prefix, extra.n.prefix),
      suffix: pick(base.n.suffix, extra.n.suffix),
    },
    nickname: pick(base.nickname, extra.nickname),
    org: pick(base.org, extra.org),
    title: pick(base.title, extra.title),
    emails: uniqBy([...base.emails, ...extra.emails], (e) => normalizeEmail(e.value)).slice(0, 20),
    phones: uniqBy(
      [...base.phones, ...extra.phones],
      (p) => toE164(p.value, country) ?? p.value.replaceAll(/\D/g, ""),
    ).slice(0, 20),
    addresses: uniqBy([...base.addresses, ...extra.addresses], (a) =>
      normalizeName([a.street, a.locality, a.region, a.postalCode, a.country].join("|")),
    ).slice(0, 10),
    birthday: base.birthday ?? extra.birthday,
    note:
      base.note.trim() === ""
        ? extra.note
        : extra.note.trim() === "" || base.note.includes(extra.note.trim())
          ? base.note
          : `${base.note}\n${extra.note}`,
    urls: uniqBy([...base.urls, ...extra.urls], (u) => u.trim()).slice(0, 10),
  };
}

/** extra의 모든 정보가 base에 이미 있는가 (가져올 필요 없음) */
export function isSubset(base: ContactInput, extra: ContactInput, country: string): boolean {
  const merged = mergeContacts(base, extra, country);
  return JSON.stringify(merged) === JSON.stringify(mergeContacts(base, base, country));
}
