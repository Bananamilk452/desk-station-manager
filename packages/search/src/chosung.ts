// 한글 초성 검색 유틸 (T5.9). 서버(인덱스의 초성 필드)와 클라이언트(스포트라이트 즉시 층)가 같이 쓴다.

const CHOSUNG = [
  "ㄱ",
  "ㄲ",
  "ㄴ",
  "ㄷ",
  "ㄸ",
  "ㄹ",
  "ㅁ",
  "ㅂ",
  "ㅃ",
  "ㅅ",
  "ㅆ",
  "ㅇ",
  "ㅈ",
  "ㅉ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
] as const;

const SYLLABLE_FIRST = 0xac00;
const SYLLABLE_LAST = 0xd7a3;
const PER_INITIAL = 588; // 21 중성 × 28 종성

/** 한글 호환 자모의 자음 (ㄱ~ㅎ, 겹자음 포함) */
const CONSONANT = /^[\u3131-\u314e]$/;

/** 완성형 음절이면 초성을, 아니면 그 글자를 그대로 돌려준다 */
export function initialOf(ch: string): string {
  const code = ch.codePointAt(0) ?? 0;
  if (code < SYLLABLE_FIRST || code > SYLLABLE_LAST) return ch;
  return CHOSUNG[Math.floor((code - SYLLABLE_FIRST) / PER_INITIAL)] ?? ch;
}

/** `한국어 검색` → `ㅎㄱㅇ ㄱㅅ` (한글이 아닌 글자는 그대로) */
export function toChosung(text: string): string {
  let out = "";
  for (const ch of text) out += initialOf(ch);
  return out;
}

/** 공백 없이 이어 붙인 초성 (`ㅎㄱㅇㄱㅅ`). 인덱스의 `chosung` 필드 */
export function chosungCompact(text: string): string {
  return toChosung(text).replace(/\s+/g, "").toLowerCase();
}

/** 검색어가 초성(자음)만으로 되어 있는가. 공백은 무시하고 자음이 하나 이상 있어야 한다 */
export function isChosungQuery(q: string): boolean {
  const chars = Array.from(q.replace(/\s+/g, ""));
  return chars.length > 0 && chars.every((c) => CONSONANT.test(c));
}

/** 초성 검색어가 텍스트의 초성에 연속으로 들어 있는가 (`ㅎㄱ` ⊂ `한국어`) */
export function matchesChosung(text: string, q: string): boolean {
  if (!isChosungQuery(q)) return false;
  return chosungCompact(text).includes(q.replace(/\s+/g, ""));
}
