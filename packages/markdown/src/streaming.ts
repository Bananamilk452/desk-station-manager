// 스트리밍 중인(아직 끝나지 않은) 마크다운을 렌더링 전에 보정한다.
// 열린 코드 블록/인라인 코드/강조/취소선을 닫고, 덜 쓴 링크·이미지·표·목록 기호처럼
// 잠깐 깨져 보이는 꼬리를 감춘다. 원문 자체는 바꾸지 않고 표시용 문자열만 만든다.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const PARTIAL_FENCE = /^ {0,3}(`{1,2}|~{1,2})$/;
/** 마지막 줄에 기호만 있으면 앞 문단이 setext 제목(h1/h2)이나 빈 제목으로 잠깐 보인다 */
const DANGLING_MARKER = /^ {0,3}(?:-+|=+|[*+]|#{1,6}|\d{1,9}[.)]|>)[ \t]*$/;
const TABLE_DELIM_CELL = /^\s*:?-+:?\s*$/;

interface Fence {
  char: string;
  len: number;
}

export function completeStreamingMarkdown(source: string): string {
  const lines = source.split("\n");

  // 1) 코드 펜스: 열린 채로 끝났으면 닫는다 (안쪽은 그대로 둔다)
  let open: Fence | null = null;
  let tailStart = 0; // 마지막으로 닫힌 코드 블록 다음 줄
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE.exec(lines[i] ?? "");
    if (m === null) continue;
    const run = m[1] ?? "";
    const char = run[0] ?? "`";
    if (open === null) {
      // 백틱 펜스의 정보 문자열에는 백틱이 들어갈 수 없다
      if (char === "`" && (m[2] ?? "").includes("`")) continue;
      open = { char, len: run.length };
    } else if (char === open.char && run.length >= open.len && (m[2] ?? "").trim() === "") {
      open = null;
      tailStart = i + 1;
    }
  }
  if (open !== null) {
    return `${source.replace(/\n?$/, "\n")}${open.char.repeat(open.len)}`;
  }

  const head = lines.slice(0, tailStart);
  let tail = lines.slice(tailStart);

  // 2) 줄 단위 꼬리 정리
  const last = tail.at(-1) ?? "";
  if (tail.length > 0 && (PARTIAL_FENCE.test(last) || DANGLING_MARKER.test(last))) {
    tail = tail.slice(0, -1);
  }
  tail = dropIncompleteTable(tail);

  // 3) 인라인 보정은 마지막 문단(빈 줄 이후)에만 한다. 강조는 문단을 넘지 않는다
  let blank = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    if ((tail[i] ?? "").trim() === "") {
      blank = i;
      break;
    }
  }
  const before = [...head, ...tail.slice(0, blank + 1)];
  const para = completeInline(tail.slice(blank + 1).join("\n"));
  return [...before, para].join("\n").replace(/\s+$/, "");
}

function cells(row: string): string[] {
  const t = row.trim().replace(/^\|/, "");
  return (t.endsWith("|") && !t.endsWith("\\|") ? t.slice(0, -1) : t).split("|");
}

/** 끝부분의 표가 아직 머리글/구분선까지 오지 않았으면 그 줄들을 감춘다 */
function dropIncompleteTable(lines: string[]): string[] {
  let start = lines.length;
  while (start > 0 && (lines[start - 1] ?? "").trimStart().startsWith("|")) start--;
  const rows = lines.slice(start);
  if (rows.length === 0) return lines;
  if (rows.length === 1) return lines.slice(0, start);
  if (rows.length === 2) {
    const header = cells(rows[0] ?? "");
    const delim = cells(rows[1] ?? "");
    const ok = delim.length === header.length && delim.every((c) => TABLE_DELIM_CELL.test(c));
    if (!ok) return lines.slice(0, start);
  }
  return lines;
}

interface Opener {
  token: string;
  at: number;
}

function completeInline(text: string): string {
  // 막 쓰기 시작한 여는 기호(예: "글자 **")는 아직 내용이 없으니 지운다
  let s = text.replace(/\s+$/, "").replace(/(^|\s)(?:\*+|~+|_{2,})$/, "$1");
  s = fixLinks(s.replace(/\s+$/, ""));

  // 인라인 코드 범위를 찾고, 열린 채로 끝났는지 본다
  const code: [number, number][] = [];
  let openTick: { at: number; len: number } | null = null;
  for (let i = 0; i < s.length;) {
    if (s[i] === "\\" && openTick === null) {
      i += 2;
      continue;
    }
    if (s[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (s[j] === "`") j++;
    const len = j - i;
    if (openTick === null) openTick = { at: i, len };
    else if (len === openTick.len) {
      code.push([openTick.at, j]);
      openTick = null;
    }
    i = j;
  }
  const inCode = (i: number) =>
    code.some(([a, b]) => i >= a && i < b) || (openTick !== null && i >= openTick.at);

  // 강조/취소선 구분자를 왼쪽부터 짝지운다
  const stack: Opener[] = [];
  for (let i = 0; i < s.length;) {
    if (inCode(i)) {
      i++;
      continue;
    }
    const ch = s[i] ?? "";
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch !== "*" && ch !== "~" && ch !== "_") {
      i++;
      continue;
    }
    let j = i;
    while (s[j] === ch) j++;
    const run = j - i;
    const prev = s[i - 1];
    const next = s[j];
    const leftFlanking = next !== undefined && !/\s/.test(next);
    const rightFlanking = prev !== undefined && !/\s/.test(prev);
    let tokens: string[] = [];
    if (ch === "*") tokens = run >= 3 ? ["**", "*"] : run === 2 ? ["**"] : ["*"];
    else if (ch === "~" && run === 2) tokens = ["~~"];
    // 밑줄은 단어 안(snake_case)에서는 강조가 아니므로 경계에 있는 __만 다룬다
    else if (ch === "_" && run === 2) {
      const wordPrev = prev !== undefined && /[\p{L}\p{N}]/u.test(prev);
      const wordNext = next !== undefined && /[\p{L}\p{N}]/u.test(next);
      if (!(wordPrev && wordNext)) tokens = ["__"];
    }
    let at = i;
    for (const token of tokens) {
      const idx = stack.findLastIndex((o) => o.token === token);
      if (rightFlanking && idx !== -1) stack.splice(idx);
      else if (leftFlanking) stack.push({ token, at });
      at += token.length;
    }
    i = j;
  }

  if (openTick !== null) {
    if (s.slice(openTick.at + openTick.len).trim() === "") s = s.slice(0, openTick.at);
    else s += "`".repeat(openTick.len);
  }
  // 내용 없이 끝난 여는 기호(예: "글자 **")는 닫지 않고 지운다
  while (stack.length > 0) {
    const top = stack.at(-1);
    if (top === undefined || s.slice(top.at + top.token.length).trim() !== "") break;
    s = s.slice(0, top.at).replace(/\s+$/, "");
    stack.pop();
  }
  return (
    s.replace(/\s+$/, "") +
    stack
      .map((o) => o.token)
      .toReversed()
      .join("")
  );
}

/** `[글자](주소` → 링크로 보이게, `[글자` → 글자만, 덜 쓴 이미지는 감춘다 */
function fixLinks(s: string): string {
  const url = /(!?)\[([^\]\n]*)\]\([^)\s]*$/.exec(s);
  if (url !== null) {
    return url[1] === "!" ? s.slice(0, url.index) : `${s.slice(0, url.index)}[${url[2] ?? ""}](#)`;
  }
  const bracket = /(!?)\[(\[?)([^\]\n]*)$/.exec(s);
  if (bracket !== null) {
    if (bracket[1] === "!") return s.slice(0, bracket.index);
    return s.slice(0, bracket.index) + (bracket[3] ?? "");
  }
  return s;
}
