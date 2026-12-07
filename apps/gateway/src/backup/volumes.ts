import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

// 복원 파일 반영 (T14.7, T14.8) 🔒
// - 일부 복원: staging에 꺼낸 파일을 파일 볼륨으로 복사한다. 덮어쓰지 않고 이름이 겹치면 번호를 붙인다.
// - 전체 복원: 볼륨 루트(마운트 지점)는 두고 안의 내용만 백업 내용으로 바꾼다.

export class RestorePathError extends Error {
  override name = "RestorePathError";
}

/** `root` 아래 상대 경로. 밖으로 나가거나 `..`/제어 문자가 있으면 거부한다 */
export function safeJoin(root: string, rel: string): string {
  // oxlint-disable-next-line no-control-regex
  if (/[\0-\x1f\x7f]/.test(rel)) throw new RestorePathError("경로에 제어 문자가 있습니다");
  const parts = rel.split(/[\\/]/).filter((s) => s !== "" && s !== ".");
  if (parts.some((s) => s === "..")) throw new RestorePathError("경로에 ..를 쓸 수 없습니다");
  const abs = path.resolve(root, ...parts);
  const r = path.resolve(root);
  if (abs !== r && !abs.startsWith(r + path.sep))
    throw new RestorePathError("경로가 허용된 위치를 벗어납니다");
  return abs;
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** `이름 (2).ext` 식으로 겹치지 않는 이름을 찾는다 */
export async function uniqueName(dir: string, name: string): Promise<string> {
  if (!(await exists(path.join(dir, name)))) return name;
  const ext = path.extname(name);
  const stem = ext === "" || ext === name ? name : name.slice(0, -ext.length);
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${stem} (${i})${ext === name ? "" : ext}`;
    if (!(await exists(path.join(dir, candidate)))) return candidate;
  }
  throw new RestorePathError("겹치지 않는 이름을 찾지 못했습니다");
}

export interface CopyResult {
  files: number;
  bytes: number;
  renamed: number;
  /** 대상 루트 기준 최상위 결과 경로들 */
  roots: string[];
}

/**
 * `src` 폴더의 항목들을 `dest` 폴더로 합친다. 같은 이름의 파일이 있으면 번호를 붙여 따로 두고(덮어쓰지 않음),
 * 폴더는 안으로 들어가 합친다. 심볼릭 링크와 특수 파일은 건너뛴다 (파일 볼륨 밖을 가리킬 수 있다).
 */
export async function mergeInto(src: string, dest: string): Promise<CopyResult> {
  const result: CopyResult = { files: 0, bytes: 0, renamed: 0, roots: [] };
  const walk = async (s: string, d: string, top: boolean): Promise<void> => {
    await mkdir(d, { recursive: true });
    for (const e of await readdir(s, { withFileTypes: true })) {
      const sp = path.join(s, e.name);
      if (e.isDirectory()) {
        const target = path.join(d, e.name);
        const st = await lstat(target).catch(() => null);
        if (st !== null && !st.isDirectory()) {
          const alt = await uniqueName(d, e.name);
          result.renamed++;
          if (top) result.roots.push(alt);
          await walk(sp, path.join(d, alt), false);
        } else {
          if (top) result.roots.push(e.name);
          await walk(sp, target, false);
        }
      } else if (e.isFile()) {
        const name = await uniqueName(d, e.name);
        if (name !== e.name) result.renamed++;
        if (top) result.roots.push(name);
        // COPYFILE_EXCL: 그 사이에 생긴 파일도 덮어쓰지 않는다
        await copyFile(sp, path.join(d, name), constants.COPYFILE_EXCL);
        result.files++;
        result.bytes += (await lstat(sp)).size;
      }
    }
  };
  await walk(src, dest, true);
  return result;
}

/** 볼륨 내용을 `src`로 바꾼다 (루트 폴더 자체는 마운트 지점이라 지우지 않는다) */
export async function replaceContents(dest: string, src: string | null): Promise<void> {
  await mkdir(dest, { recursive: true });
  for (const name of await readdir(dest))
    await rm(path.join(dest, name), { recursive: true, force: true });
  if (src === null || !(await exists(src))) return;
  for (const name of await readdir(src))
    await cp(path.join(src, name), path.join(dest, name), {
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      force: false,
      errorOnExist: true,
    });
}
