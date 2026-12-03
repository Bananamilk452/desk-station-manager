import { isChosungQuery } from "./chosung.ts";

// 검색어 정리와 분류 (T5.4). 엔진에 넘기기 전에 쓴다.

export const MAX_QUERY_CHARS = 200;

/** 하이라이트 표시 (제어 문자라 문서 본문과 섞이지 않는다. 인덱싱 전에 원문에서 지운다) */
export const MARK_START = "\u0002";
export const MARK_END = "\u0003";

// oxlint-disable-next-line no-control-regex -- 제어 문자를 지우는 것이 목적이다
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** 제어 문자(하이라이트 표시 포함)를 지운다. 줄바꿈/탭은 남긴다 */
export function stripControl(s: string): string {
  return s.replace(CONTROL, "");
}

export function normalizeQuery(q: string): string {
  return Array.from(stripControl(q).normalize("NFC").replace(/\s+/g, " ").trim())
    .slice(0, MAX_QUERY_CHARS)
    .join("");
}

const HANGUL = /[\uac00-\ud7a3]/;

export type QueryKind = "empty" | "chosung" | "short-hangul" | "normal";

/**
 * - `chosung`: 자음만 (`ㅎㄱ`) → 초성 필드 부분 일치
 * - `short-hangul`: 공백 없는 4글자 이하 한글 → 형태소 검색 + 제목 부분 일치 보완
 *   (합성어 뒷부분 `찌개` ⊂ `김치찌개`는 형태소 단위 검색으로 안 잡힌다, ADR 026)
 */
export function classifyQuery(q: string): QueryKind {
  if (q === "") return "empty";
  if (isChosungQuery(q)) return "chosung";
  if (!q.includes(" ") && Array.from(q).length <= 4 && HANGUL.test(q)) return "short-hangul";
  return "normal";
}

/** Meilisearch 필터의 큰따옴표 문자열 */
export function quoteFilter(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** 대소문자를 무시하고 처음 나오는 부분에 하이라이트 표시를 넣는다 */
export function markFirst(text: string, needle: string): string {
  if (needle === "") return text;
  const i = text.toLowerCase().indexOf(needle.toLowerCase());
  if (i < 0) return text;
  return `${text.slice(0, i)}${MARK_START}${text.slice(i, i + needle.length)}${MARK_END}${text.slice(i + needle.length)}`;
}

/** 하이라이트 표시가 든 문자열을 조각으로 나눈다 (웹 렌더링용, HTML을 쓰지 않는다) */
export function splitMarks(text: string): Array<{ text: string; mark: boolean }> {
  const out: Array<{ text: string; mark: boolean }> = [];
  let mark = false;
  let buf = "";
  for (const ch of text) {
    if (ch === MARK_START || ch === MARK_END) {
      if (buf !== "") out.push({ text: buf, mark });
      buf = "";
      mark = ch === MARK_START;
      continue;
    }
    buf += ch;
  }
  if (buf !== "") out.push({ text: buf, mark });
  return out;
}
