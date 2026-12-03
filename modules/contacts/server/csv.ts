import Papa from "papaparse";
import type { ContactInput } from "../shared/types.ts";
import { displayName, emptyContact } from "./vcard.ts";

// CSV 가져오기 (T3.29): Google 연락처 내보내기(새 형식/옛 형식), Outlook, 간단한 이름/전화/이메일 표.
// Google은 한 칸에 여러 값을 " ::: "로 넣는다.

const MULTI = " ::: ";

function cell(row: Record<string, string>, ...names: string[]): string {
  for (const n of names) {
    const v = row[n];
    if (v !== undefined && v.trim() !== "") return v.trim();
  }
  return "";
}

function split(v: string): string[] {
  return v
    .split(MULTI)
    .map((s) => s.trim())
    .filter(Boolean);
}

function label(v: string): string {
  const t = v
    .replace(/^\*\s*/, "")
    .trim()
    .toLowerCase();
  if (/mobile|cell|휴대/.test(t)) return "cell";
  if (/home|집/.test(t)) return "home";
  if (/work|회사|직장/.test(t)) return "work";
  return /^[a-z0-9-]{1,20}$/.test(t) ? t : "";
}

/** 번호가 붙은 열 묶음 (`E-mail 1 - Value`, `Phone 2 - Label` …) */
function numbered(
  row: Record<string, string>,
  kind: string,
): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [];
  for (let i = 1; i <= 20; i++) {
    const value = cell(row, `${kind} ${i} - Value`);
    if (value === "") continue;
    const l = cell(row, `${kind} ${i} - Label`, `${kind} ${i} - Type`);
    for (const v of split(value)) out.push({ label: label(l), value: v });
  }
  return out;
}

export interface CsvResult {
  contacts: ContactInput[];
  warnings: string[];
}

export function parseCsv(text: string): CsvResult {
  const res = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
  });
  const warnings = res.errors
    .slice(0, 5)
    .map((e) => `${e.row === undefined ? "" : `${e.row + 2}행: `}${e.message}`);
  const contacts: ContactInput[] = [];
  for (const row of res.data) {
    const c = emptyContact();
    c.n = {
      given: cell(row, "First Name", "Given Name", "이름(名)"),
      additional: cell(row, "Middle Name", "Additional Name"),
      family: cell(row, "Last Name", "Family Name", "성"),
      prefix: cell(row, "Name Prefix", "Title"),
      suffix: cell(row, "Name Suffix", "Suffix"),
    };
    c.fn = cell(row, "Name", "Display Name", "Full Name", "이름");
    c.nickname = cell(row, "Nickname");
    c.org = cell(row, "Organization Name", "Organization 1 - Name", "Company", "회사");
    c.title = cell(row, "Organization Title", "Organization 1 - Title", "Job Title", "직함");
    c.note = cell(row, "Notes", "Note", "메모");
    const bday = cell(row, "Birthday", "생일");
    const m = /^(\d{4}|-{1,2})-?(\d{2})-?(\d{2})$/.exec(bday);
    if (m !== null)
      c.birthday = m[1]?.startsWith("-") === true ? `--${m[2]}-${m[3]}` : `${m[1]}-${m[2]}-${m[3]}`;

    for (const e of numbered(row, "E-mail")) c.emails.push({ value: e.value, type: e.label });
    for (const p of numbered(row, "Phone")) c.phones.push({ value: p.value, type: p.label });
    // 간단한 표 / Outlook
    for (const [col, type] of [
      ["E-mail Address", ""],
      ["Email", ""],
      ["이메일", ""],
      ["E-mail 2 Address", ""],
    ] as const) {
      for (const v of split(cell(row, col))) c.emails.push({ value: v, type });
    }
    for (const [col, type] of [
      ["Mobile Phone", "cell"],
      ["Home Phone", "home"],
      ["Business Phone", "work"],
      ["Phone", ""],
      ["전화번호", "cell"],
      ["휴대폰", "cell"],
    ] as const) {
      for (const v of split(cell(row, col))) c.phones.push({ value: v, type });
    }
    for (let i = 1; i <= 5; i++) {
      const street = cell(row, `Address ${i} - Street`);
      const locality = cell(row, `Address ${i} - City`);
      const region = cell(row, `Address ${i} - Region`);
      const postalCode = cell(row, `Address ${i} - Postal Code`);
      const country = cell(row, `Address ${i} - Country`);
      const formatted = cell(row, `Address ${i} - Formatted`);
      if (
        [street, locality, region, postalCode, country].every((x) => x === "") &&
        formatted === ""
      )
        continue;
      c.addresses.push({
        type: label(cell(row, `Address ${i} - Label`, `Address ${i} - Type`)),
        street: street === "" ? formatted.replaceAll(/\s*\n\s*/g, " ") : street,
        locality,
        region,
        postalCode,
        country,
      });
    }
    for (let i = 1; i <= 5; i++) {
      const v = cell(row, `Website ${i} - Value`);
      if (v !== "") c.urls.push(...split(v));
    }
    if (c.fn === "") c.fn = displayName(c);
    if (c.fn === "" && c.emails.length === 0 && c.phones.length === 0) continue;
    contacts.push(c);
  }
  if (contacts.length === 0 && res.data.length > 0)
    warnings.push("이름/전화/이메일 열을 찾지 못했습니다. Google 연락처 CSV 형식인지 확인하세요.");
  return { contacts, warnings };
}
