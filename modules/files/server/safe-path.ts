import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import {
  isAgentProtectedPath,
  isReservedPath,
  normalizeVirtualPath,
  PathError,
  RESERVED_DIR,
} from "../shared/paths.ts";

// 경로 검증 (T2.1, SPEC 7.1 "경로 탈출 방지가 최우선").
// 파일 볼륨에 닿는 모든 코드(files, notes, 압축 해제, 업로드)는 이 함수 하나로만 디스크 경로를 얻는다.
//
// 1. 가상 경로를 정규화한다 (shared/paths.ts: NFC, `..` 거부, 제어 문자/백슬래시 거부).
// 2. 루트의 실제 경로(realpath)를 구한다.
// 3. 존재하는 가장 깊은 조상까지 realpath로 풀어 심볼릭 링크를 따라간 뒤, 결과가 루트 하위인지 검사한다.
//    루트 밖을 가리키는 링크는 거부한다. 루트 안을 가리키는 링크는 허용한다.
// 4. `follow: false`면 마지막 구간은 풀지 않는다 (링크 자체를 지우거나 이름을 바꿀 때).
//
// 한계: 검사와 사용 사이에 누군가 링크를 바꿔치기하는 경쟁(TOCTOU)은 막지 못한다. 파일 볼륨에 쓸 수 있는 주체는
// 소유자 자신(웹, SMB)뿐이라는 전제다 (ADR 013).

export interface ResolvedPath {
  /** 정규화된 가상 경로 */
  virtual: string;
  /** 디스크 경로 (심볼릭 링크를 푼 결과, follow=false면 마지막 구간은 그대로) */
  real: string;
  /** 디스크에 있는가 */
  exists: boolean;
}

export interface ResolveOptions {
  /** 마지막 구간의 심볼릭 링크를 따라간다 (기본 true) */
  follow?: boolean;
  /** 없으면 NOT_FOUND (기본 false: 새로 만들 경로도 허용) */
  mustExist?: boolean;
  /** 내부 디렉터리(.desk) 접근 허용 (휴지통/업로드 구현 전용) */
  allowReserved?: boolean;
  /**
   * 에이전트 쓰기 도구용 (ADR 029): `/.agent/` 등 보호 폴더면 PROTECTED. 루트 안의 심볼릭 링크로 돌아 들어가는
   * 경우까지 막으려고 실제 경로로도 한 번 더 검사한다.
   */
  agentWrite?: boolean;
}

const rootCache = new Map<string, string>();

async function realRoot(root: string): Promise<string> {
  const hit = rootCache.get(root);
  if (hit !== undefined) return hit;
  const real = await realpath(root);
  rootCache.set(root, real);
  return real;
}

/** target이 root 자신이거나 그 하위인가 (디스크 경로) */
export function isInsideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR")) return false;
    throw err;
  }
}

export function isErrno(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}

/** 경로 구간들의 존재하는 가장 깊은 조상을 realpath로 풀고 나머지를 붙인다 */
async function resolveExistingPrefix(
  rootReal: string,
  segments: string[],
): Promise<{ real: string; exists: boolean }> {
  for (let i = segments.length; i >= 0; i--) {
    const candidate = path.join(rootReal, ...segments.slice(0, i));
    if (i > 0 && !(await exists(candidate))) continue;
    let resolved: string;
    try {
      resolved = await realpath(candidate);
    } catch (err) {
      // 깨진 링크(대상 없음) 또는 링크 순환
      if (isErrno(err, "ENOENT") || isErrno(err, "ELOOP")) {
        throw new PathError("OUTSIDE", "열 수 없는 심볼릭 링크입니다");
      }
      throw err;
    }
    if (!isInsideRoot(rootReal, resolved)) {
      throw new PathError("OUTSIDE", "파일 볼륨 밖을 가리키는 경로입니다");
    }
    const tail = segments.slice(i);
    return { real: path.join(resolved, ...tail), exists: tail.length === 0 };
  }
  // i=0(루트)은 항상 존재하므로 여기 오지 않는다
  throw new PathError("NOT_FOUND", "경로를 찾을 수 없습니다");
}

export async function resolveSafePath(
  root: string,
  input: unknown,
  opts: ResolveOptions = {},
): Promise<ResolvedPath> {
  const virtual = normalizeVirtualPath(input);
  if (!opts.allowReserved && isReservedPath(virtual)) {
    throw new PathError("RESERVED", "내부 폴더에는 접근할 수 없습니다");
  }
  const rootReal = await realRoot(root);
  const segments = virtual.split("/").filter(Boolean);
  const follow = opts.follow ?? true;

  let result: { real: string; exists: boolean };
  if (follow || segments.length === 0) {
    result = await resolveExistingPrefix(rootReal, segments);
  } else {
    const parent = await resolveExistingPrefix(rootReal, segments.slice(0, -1));
    const real = path.join(parent.real, segments.at(-1) ?? "");
    result = { real, exists: parent.exists && (await exists(real)) };
  }

  // 대소문자 무시 파일 시스템에서 `.DESK` 같은 별칭으로 내부 폴더에 닿는 경우까지 막는다.
  if (!opts.allowReserved) {
    const rel = path.relative(rootReal, result.real).split(path.sep)[0] ?? "";
    if (rel.toLowerCase() === RESERVED_DIR) {
      throw new PathError("RESERVED", "내부 폴더에는 접근할 수 없습니다");
    }
  }
  if (opts.agentWrite) {
    const first = path.relative(rootReal, result.real).split(path.sep)[0] ?? "";
    if (isAgentProtectedPath(virtual) || isAgentProtectedPath(`/${first}`)) {
      throw new PathError("PROTECTED", "에이전트는 이 폴더에 쓸 수 없습니다");
    }
  }
  if (opts.mustExist && !result.exists) {
    throw new PathError("NOT_FOUND", "파일이나 폴더를 찾을 수 없습니다");
  }
  return { virtual, real: result.real, exists: result.exists };
}

/** 디스크 경로를 가상 경로로 되돌린다 (루트 밖이면 null) */
export async function toVirtualPath(root: string, real: string): Promise<string | null> {
  const rootReal = await realRoot(root);
  if (!isInsideRoot(rootReal, real)) return null;
  const rel = path.relative(rootReal, real);
  return rel === "" ? "/" : `/${rel.split(path.sep).join("/")}`;
}

/** 심볼릭 링크가 루트 안의 존재하는 대상을 가리키는가 (목록 표시, 복사 시 사용) */
export async function symlinkTargetInside(root: string, linkReal: string): Promise<boolean> {
  try {
    const target = await realpath(linkReal);
    return isInsideRoot(await realRoot(root), target);
  } catch {
    return false;
  }
}

/** 루트의 realpath (테스트/내부용) */
export function rootRealPath(root: string): Promise<string> {
  return realRoot(root);
}
