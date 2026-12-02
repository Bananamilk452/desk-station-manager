import { createReadStream, createWriteStream, type Stats } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  utimes,
} from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { mimeOf } from "../shared/kinds.ts";
import { extName, numberedName } from "../shared/paths.ts";
import type { ConflictPolicy, FileEntry } from "../shared/types.ts";
import { isErrno, symlinkTargetInside } from "./safe-path.ts";

// 파일 시스템 공통 동작. 경로는 모두 resolveSafePath를 거친 디스크 경로여야 한다.

export function entryType(s: Stats): FileEntry["type"] {
  if (s.isSymbolicLink()) return "symlink";
  if (s.isDirectory()) return "dir";
  if (s.isFile()) return "file";
  return "other";
}

/** 목록용 항목. 심볼릭 링크는 대상 정보를 보여 주되, 루트 밖이면 broken으로 표시한다. */
export async function buildEntry(
  root: string,
  real: string,
  virtual: string,
  s?: Stats,
): Promise<FileEntry> {
  const ls = s ?? (await lstat(real));
  const name = virtual === "/" ? "" : (virtual.split("/").at(-1) ?? "");
  let type = entryType(ls);
  let size = ls.size;
  let mtime = ls.mtimeMs;
  let broken: boolean | undefined;
  if (ls.isSymbolicLink()) {
    if (await symlinkTargetInside(root, real)) {
      const ts = await stat(real);
      type = ts.isDirectory() ? "dir" : ts.isFile() ? "file" : "other";
      size = ts.size;
      mtime = ts.mtimeMs;
    } else {
      broken = true;
    }
  }
  const entry: FileEntry = {
    name,
    path: virtual,
    type,
    size: type === "dir" ? 0 : size,
    mtime: Math.round(mtime),
    ext: type === "dir" ? "" : extName(name),
    mime: type === "dir" ? "inode/directory" : mimeOf(name),
    hidden: name.startsWith("."),
  };
  if (broken === true) entry.broken = true;
  return entry;
}

export interface WalkItem {
  real: string;
  /** 시작점 기준 상대 경로 (POSIX) */
  rel: string;
  stats: Stats;
}

/**
 * 하위 항목을 깊이 우선으로 돈다 (시작점 포함). 루트 밖을 가리키는 심볼릭 링크는 건너뛰고 onSkip으로 알린다.
 * 루트 안을 가리키는 링크는 따라가지 않고 링크 자체로 다룬다 (순환 방지).
 */
export async function* walk(
  root: string,
  start: string,
  opts: { signal?: AbortSignal; onSkip?: (real: string) => void; skipNames?: Set<string> } = {},
): AsyncGenerator<WalkItem> {
  const stack: Array<{ real: string; rel: string }> = [{ real: start, rel: "" }];
  while (stack.length > 0) {
    opts.signal?.throwIfAborted();
    const cur = stack.pop();
    if (cur === undefined) break;
    let s: Stats;
    try {
      s = await lstat(cur.real);
    } catch (err) {
      if (isErrno(err, "ENOENT")) continue;
      throw err;
    }
    if (s.isSymbolicLink() && !(await symlinkTargetInside(root, cur.real))) {
      opts.onSkip?.(cur.real);
      continue;
    }
    yield { real: cur.real, rel: cur.rel, stats: s };
    if (s.isDirectory()) {
      const names = await readdir(cur.real);
      for (const name of names.toSorted().toReversed()) {
        if (opts.skipNames?.has(name) === true && cur.rel === "") continue;
        stack.push({
          real: path.join(cur.real, name),
          rel: cur.rel === "" ? name : `${cur.rel}/${name}`,
        });
      }
    }
  }
}

/** 하위 파일 수/크기 합계 (진행률 계산, 속성 보기) */
export async function measure(
  root: string,
  starts: string[],
  opts: { signal?: AbortSignal; limit?: number; deadline?: number } = {},
): Promise<{ files: number; dirs: number; bytes: number; partial: boolean }> {
  const out = { files: 0, dirs: 0, bytes: 0, partial: false };
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  for (const start of starts) {
    for await (const item of walk(root, start, opts.signal ? { signal: opts.signal } : {})) {
      if (item.stats.isDirectory()) out.dirs++;
      else {
        out.files++;
        out.bytes += item.stats.size;
      }
      if (
        out.files + out.dirs >= limit ||
        (opts.deadline !== undefined && Date.now() > opts.deadline)
      ) {
        out.partial = true;
        return out;
      }
    }
  }
  return out;
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch (err) {
    if (isErrno(err, "ENOENT")) return false;
    throw err;
  }
}

/** 이름 충돌 시 정책에 따라 대상 경로를 정한다 (T2.8). null이면 건너뛴다. */
export async function resolveConflict(
  dest: string,
  policy: ConflictPolicy,
): Promise<{ dest: string; replace: boolean } | null> {
  if (!(await pathExists(dest))) return { dest, replace: false };
  if (policy === "skip") return null;
  if (policy === "overwrite") return { dest, replace: true };
  const dir = path.dirname(dest);
  const name = path.basename(dest);
  for (let n = 2; n < 10_000; n++) {
    const candidate = path.join(dir, numberedName(name, n));
    if (!(await pathExists(candidate))) return { dest: candidate, replace: false };
  }
  throw new Error("겹치지 않는 이름을 찾지 못했습니다");
}

export interface CopyProgress {
  onBytes: (n: number) => void;
  onItem: (rel: string) => void;
  onSkip: (real: string) => void;
}

/** 파일 하나를 스트림으로 복사한다 (진행률, 취소). mtime을 보존한다. */
export async function copyFileWithProgress(
  src: string,
  dest: string,
  signal: AbortSignal,
  onBytes: (n: number) => void,
): Promise<void> {
  const s = await stat(src);
  if (s.size < 256 * 1024) {
    signal.throwIfAborted();
    await copyFile(src, dest);
    onBytes(s.size);
  } else {
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        onBytes(chunk.length);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(createReadStream(src), counter, createWriteStream(dest), { signal });
    } catch (err) {
      await rm(dest, { force: true });
      throw err;
    }
  }
  await utimes(dest, s.atime, s.mtime);
}

/**
 * src(파일/폴더)를 dest로 복사한다. 폴더끼리 겹치면 정책에 따라 합치거나(overwrite) 건너뛴다.
 * 루트 밖 링크는 건너뛰고, 루트 안 링크는 같은 대상의 링크로 다시 만든다.
 */
export async function copyTree(
  root: string,
  src: string,
  dest: string,
  policy: ConflictPolicy,
  signal: AbortSignal,
  progress: CopyProgress,
): Promise<void> {
  for await (const item of walk(root, src, { signal, onSkip: progress.onSkip })) {
    const target = item.rel === "" ? dest : path.join(dest, ...item.rel.split("/"));
    progress.onItem(item.rel);
    if (item.stats.isDirectory()) {
      if (await pathExists(target)) {
        const ts = await lstat(target);
        if (!ts.isDirectory()) {
          if (policy !== "overwrite") {
            progress.onSkip(item.real);
            continue;
          }
          await rm(target, { force: true });
          await mkdir(target);
        }
      } else {
        await mkdir(target);
      }
      continue;
    }
    if (item.rel !== "" && (await pathExists(target))) {
      if (policy === "skip") {
        progress.onSkip(item.real);
        progress.onBytes(item.stats.size);
        continue;
      }
      await rm(target, { recursive: true, force: true });
    }
    if (item.stats.isSymbolicLink()) {
      await symlink(await readlink(item.real), target);
      continue;
    }
    if (!item.stats.isFile()) {
      progress.onSkip(item.real);
      continue;
    }
    await copyFileWithProgress(item.real, target, signal, progress.onBytes);
  }
}

/** 이동: 같은 파일 시스템이면 rename, 아니면 복사 후 삭제 */
export async function moveEntry(
  root: string,
  src: string,
  dest: string,
  signal: AbortSignal,
  progress: CopyProgress,
): Promise<void> {
  try {
    await rename(src, dest);
  } catch (err) {
    if (!isErrno(err, "EXDEV")) throw err;
    await copyTree(root, src, dest, "overwrite", signal, progress);
    await rm(src, { recursive: true, force: true });
  }
}

/** 항목을 dest로 옮기되 dest가 있으면 먼저 지운다 (덮어쓰기). 폴더끼리면 내용을 합친다. */
export async function moveReplacing(
  root: string,
  src: string,
  dest: string,
  signal: AbortSignal,
  progress: CopyProgress,
): Promise<void> {
  const [ss, ds] = await Promise.all([lstat(src), lstat(dest)]);
  if (ss.isDirectory() && ds.isDirectory()) {
    for (const name of await readdir(src)) {
      signal.throwIfAborted();
      const s = path.join(src, name);
      const d = path.join(dest, name);
      if (await pathExists(d)) await moveReplacing(root, s, d, signal, progress);
      else await moveEntry(root, s, d, signal, progress);
    }
    await rm(src, { recursive: true, force: true });
    return;
  }
  await rm(dest, { recursive: true, force: true });
  await moveEntry(root, src, dest, signal, progress);
}
