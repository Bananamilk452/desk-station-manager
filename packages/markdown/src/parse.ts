import { parse as parseYaml, YAMLParseError } from "yaml";

// 마크다운 문서 분석 (서버/웹 공용, React 없음). 옵시디언 볼트 규칙을 따른다:
// - 프론트매터: 문서 맨 앞의 `---` ~ `---` YAML 블록 (T2.27)
// - 위키링크: `[[대상]]`, `[[대상|별칭]]`, `[[대상#제목]]`, `![[이미지.png]]` (T2.26)
// - 태그: 본문의 `#태그`(코드 블록 제외)와 프론트매터 `tags` (T2.32)

export interface Frontmatter {
  /** 파싱한 값. 블록이 없거나 오류면 null */
  data: Record<string, unknown> | null;
  /** `---` 줄을 포함한 원문 블록 (없으면 "") */
  raw: string;
  /** 프론트매터 뒤의 본문 */
  body: string;
  /** YAML 오류 메시지 */
  error: string | null;
}

const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(text: string): Frontmatter {
  const src = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const m = FRONTMATTER.exec(src);
  if (m === null) return { data: null, raw: "", body: src, error: null };
  const raw = m[0];
  const body = src.slice(raw.length);
  try {
    // 별칭 폭탄(billion laughs)을 막기 위해 별칭 수를 제한한다
    const value: unknown = parseYaml(m[1] ?? "", { maxAliasCount: 50 });
    if (value === null || value === undefined) return { data: {}, raw, body, error: null };
    if (typeof value !== "object" || Array.isArray(value)) {
      return { data: null, raw, body, error: "프론트매터는 키-값 형식이어야 합니다" };
    }
    return { data: { ...value }, raw, body, error: null };
  } catch (err) {
    const msg =
      err instanceof YAMLParseError ? (err.message.split("\n")[0] ?? "YAML 오류") : "YAML 오류";
    return { data: null, raw, body, error: msg };
  }
}

export interface Wikilink {
  /** `[[` `]]` 사이 원문 */
  raw: string;
  /** 링크 대상 (경로 또는 노트 이름, 확장자 생략 가능) */
  target: string;
  heading: string | null;
  alias: string | null;
  /** `![[...]]` 임베드 */
  embed: boolean;
}

export function parseWikilinkInner(inner: string, embed = false): Wikilink | null {
  const raw = inner;
  const [left, alias] = splitOnce(inner, "|");
  const [target, heading] = splitOnce(left, "#");
  const t = target.trim();
  if (t === "" && (heading ?? "").trim() === "") return null;
  return {
    raw,
    target: t,
    heading: heading === undefined ? null : heading.trim() || null,
    alias: alias === undefined ? null : alias.trim() || null,
    embed,
  };
}

function splitOnce(s: string, sep: string): [string, string | undefined] {
  const i = s.indexOf(sep);
  return i < 0 ? [s, undefined] : [s.slice(0, i), s.slice(i + 1)];
}

const WIKILINK = /(!?)\[\[([^[\]\n]{1,300})\]\]/g;

/** 코드 블록과 인라인 코드를 같은 길이의 공백으로 지운다 (링크/태그 추출에서 제외) */
export function maskCode(body: string): string {
  return body
    .replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)/g, (m) =>
      m.replace(/[^\n]/g, " "),
    )
    .replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
}

export function extractWikilinks(body: string): Wikilink[] {
  const out: Wikilink[] = [];
  for (const m of maskCode(body).matchAll(WIKILINK)) {
    const link = parseWikilinkInner(m[2] ?? "", m[1] === "!");
    if (link !== null) out.push(link);
  }
  return out;
}

// 태그: 앞이 공백/줄 시작이고, 숫자만으로 된 것(#123)은 제외. 한글 포함.
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

export function extractTags(body: string, frontmatter: Record<string, unknown> | null): string[] {
  const tags = new Set<string>();
  for (const m of maskCode(body).matchAll(TAG)) {
    const t = (m[2] ?? "").replace(/\/+$/, "");
    if (t !== "") tags.add(t);
  }
  const fm = frontmatter?.["tags"] ?? frontmatter?.["tag"];
  const list = Array.isArray(fm) ? fm : typeof fm === "string" ? fm.split(/[,\s]+/) : [];
  for (const v of list) {
    if (typeof v === "string" || typeof v === "number") {
      const t = String(v).trim().replace(/^#/, "");
      if (t !== "") tags.add(t);
    }
  }
  return [...tags].toSorted((a, b) => a.localeCompare(b, "ko"));
}

/** 문서 제목: 프론트매터 title → 첫 번째 `# 제목` → 파일 이름 */
export function noteTitle(path: string, fm: Frontmatter): string {
  const t = fm.data?.["title"];
  if (typeof t === "string" && t.trim() !== "") return t.trim();
  const h1 = /^#[ \t]+(.+)$/m.exec(maskCode(fm.body));
  if (h1?.[1] !== undefined) return h1[1].trim();
  return stem(path);
}

export function stem(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.(md|markdown)$/i, "");
}

const NOTE_EXT = /\.(md|markdown)$/i;

/**
 * 위키링크 대상을 볼트 안의 파일 경로로 찾는다 (옵시디언 방식).
 * 1) 볼트 기준 경로가 정확히 맞는 파일, 2) 확장자를 붙인 경로, 3) 이름이 같은 파일 중 현재 노트와 가장 가까운 것.
 * `files`는 볼트 기준 상대 경로(`folder/note.md`) 목록이다.
 */
export function resolveWikilink(
  target: string,
  files: readonly string[],
  fromPath?: string,
): string | null {
  const t = target.replace(/^\/+/, "").normalize("NFC");
  if (t === "") return fromPath ?? null;
  const lower = t.toLowerCase();
  const withExt =
    NOTE_EXT.test(t) || /\.[a-z0-9]{1,8}$/i.test(t) ? [lower] : [`${lower}.md`, lower];
  for (const cand of withExt) {
    const hit = files.find((f) => f.toLowerCase() === cand);
    if (hit !== undefined) return hit;
  }
  // 이름(경로 끝)이 같은 파일
  const suffixes = withExt.map((c) => `/${c}`);
  const matches = files.filter((f) => {
    const fl = `/${f.toLowerCase()}`;
    return suffixes.some((s) => fl.endsWith(s));
  });
  if (matches.length === 0) return null;
  if (matches.length === 1 || fromPath === undefined) return matches[0] ?? null;
  const fromDir = fromPath.slice(0, fromPath.lastIndexOf("/") + 1);
  const score = (f: string) => {
    let i = 0;
    while (i < f.length && i < fromDir.length && f[i] === fromDir[i]) i++;
    return i * 1000 - f.length;
  };
  return matches.toSorted((a, b) => score(b) - score(a))[0] ?? null;
}

/** 위키링크 대상의 새 노트 경로 (없는 노트를 클릭했을 때) */
export function newNotePathFor(target: string): string {
  const t = target.replace(/^\/+/, "").replace(/[\\:*?"<>|]/g, "-");
  return NOTE_EXT.test(t) ? t : `${t}.md`;
}
