// 파일 볼륨 안의 "가상 경로" 규칙 (T2.1). 서버와 웹이 함께 쓴다.
// 가상 경로는 항상 `/`로 시작하는 POSIX 형식이고 파일 볼륨 루트(`/data/files`) 기준이다: `/`, `/Docs/a.md`.
// 이 파일은 문자열만 다룬다. 실제 디스크 경로 해석과 심볼릭 링크 검사는 server/safe-path.ts가 한다.

export const MAX_PATH_LENGTH = 4096;
export const MAX_NAME_BYTES = 255;
/** 루트 바로 아래의 내부 디렉터리 (휴지통, 업로드 임시 파일). 일반 API로는 접근할 수 없다. */
export const RESERVED_DIR = ".desk";

/**
 * 에이전트 쓰기 도구가 쓸 수 없는 루트 바로 아래 폴더 (ADR 029, 030). `/.agent/skills`는 사용자 스킬이라
 * 에이전트가 고치면 인젝션이 다음 run까지 이어진다. `.desk`(휴지통, 임시 파일)는 원래 막혀 있다.
 */
export const AGENT_PROTECTED_DIRS = [".agent", RESERVED_DIR] as const;

export type PathErrorCode = "INVALID" | "RESERVED" | "OUTSIDE" | "NOT_FOUND" | "PROTECTED";

export class PathError extends Error {
  override name = "PathError";
  readonly code: PathErrorCode;

  constructor(code: PathErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// 제어 문자(C0, DEL, C1)와 경로 구분자 혼동을 일으키는 백슬래시
// oxlint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\\]/;
// 새 이름에서 추가로 막는 문자: Windows/SMB 클라이언트가 다루지 못하는 문자
const FORBIDDEN_NEW_NAME_CHARS = /[<>:"|?*/]/;
const encoder = new TextEncoder();

/**
 * 사용자가 준 경로를 가상 경로로 정규화한다. 실패하면 PathError.
 * - 유니코드는 NFC로 맞춘다 (macOS SMB 클라이언트는 NFD를 보낸다).
 * - `.`과 빈 구간은 버리고, `..` 구간은 해석하지 않고 거부한다.
 * - 퍼센트 인코딩은 풀지 않는다 (`%2e%2e`는 그 이름의 파일일 뿐이다). 디코딩은 HTTP 계층에서 한 번만 한다.
 */
export function normalizeVirtualPath(input: unknown): string {
  if (typeof input !== "string") throw new PathError("INVALID", "경로가 문자열이 아닙니다");
  if (input.length > MAX_PATH_LENGTH) throw new PathError("INVALID", "경로가 너무 깁니다");
  const nfc = input.normalize("NFC");
  if (FORBIDDEN_CHARS.test(nfc)) {
    throw new PathError("INVALID", "경로에 사용할 수 없는 문자가 있습니다");
  }
  const segments: string[] = [];
  for (const seg of nfc.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") throw new PathError("INVALID", "상위 디렉터리(..)는 사용할 수 없습니다");
    if (encoder.encode(seg).length > MAX_NAME_BYTES) {
      throw new PathError("INVALID", "이름이 너무 깁니다");
    }
    segments.push(seg);
  }
  return `/${segments.join("/")}`;
}

/** 첫 구간이 내부 디렉터리(.desk)인가. 대소문자를 구분하지 않는 파일 시스템을 고려해 소문자로 비교한다. */
export function isReservedPath(virtualPath: string): boolean {
  const first = virtualPath.split("/")[1] ?? "";
  return first.toLowerCase() === RESERVED_DIR;
}

/** 첫 구간이 에이전트 쓰기 금지 폴더인가 (대소문자 무시) */
export function isAgentProtectedPath(virtualPath: string): boolean {
  const first = (virtualPath.split("/")[1] ?? "").toLowerCase();
  return AGENT_PROTECTED_DIRS.some((d) => d === first);
}

/** 새로 만드는 파일/폴더 이름 검사. 통과하면 NFC로 맞춘 이름을 돌려준다. */
export function validateNewName(input: unknown): string {
  if (typeof input !== "string") throw new PathError("INVALID", "이름이 문자열이 아닙니다");
  const name = input.normalize("NFC");
  if (name.trim() === "") throw new PathError("INVALID", "이름이 비어 있습니다");
  if (name === "." || name === "..") throw new PathError("INVALID", "사용할 수 없는 이름입니다");
  if (FORBIDDEN_CHARS.test(name) || FORBIDDEN_NEW_NAME_CHARS.test(name)) {
    throw new PathError("INVALID", '이름에 / \\ < > : " | ? * 와 제어 문자는 쓸 수 없습니다');
  }
  if (/[. ]$/.test(name)) throw new PathError("INVALID", "이름은 점이나 공백으로 끝날 수 없습니다");
  if (encoder.encode(name).length > MAX_NAME_BYTES) {
    throw new PathError("INVALID", "이름이 너무 깁니다");
  }
  return name;
}

export function joinPath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

export function parentPath(p: string): string {
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

export function baseName(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

/** 확장자 (소문자, 점 없이). 없으면 "" */
export function extName(name: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/** child가 parent 자신이거나 그 하위인가 (가상 경로끼리) */
export function isSameOrInside(parent: string, child: string): boolean {
  if (parent === "/") return true;
  return child === parent || child.startsWith(`${parent}/`);
}

/** `name (2).ext` 형식으로 겹치지 않는 이름을 만든다 (T2.8) */
export function numberedName(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name} (${n})`;
  return `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
}

/** 브레드크럼용 구간 목록: `/a/b` → [{name:"a",path:"/a"},{name:"b",path:"/a/b"}] */
export function pathCrumbs(p: string): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  let acc = "";
  for (const seg of p.split("/").filter(Boolean)) {
    acc += `/${seg}`;
    out.push({ name: seg, path: acc });
  }
  return out;
}
