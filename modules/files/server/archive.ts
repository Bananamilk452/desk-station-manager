import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, utimes } from "node:fs/promises";
import path from "node:path";
import { Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipArchive } from "archiver";
import * as yauzl from "yauzl";
import { joinPath, normalizeVirtualPath, PathError, RESERVED_DIR } from "../shared/paths.ts";
import type { ConflictPolicy } from "../shared/types.ts";
import { pathExists, resolveConflict, walk } from "./fs-utils.ts";
import { resolveSafePath } from "./safe-path.ts";

// 압축/압축 해제 (T2.10).
// 🔒 압축 해제는 항목 이름을 그대로 쓰지 않는다. 가상 경로 규칙으로 정규화한 뒤 resolveSafePath로 대상 폴더 하위인지
// 다시 확인한다 (zip slip). 심볼릭 링크 항목은 만들지 않고 건너뛴다. 압축 폭탄을 막으려고 전체 크기와 항목 수를 제한한다.

export interface ExtractLimits {
  maxEntries: number;
  maxTotalBytes: number;
}

export const DEFAULT_EXTRACT_LIMITS: ExtractLimits = {
  maxEntries: 100_000,
  maxTotalBytes: 50 * 1024 * 1024 * 1024,
};

export interface ExtractProgress {
  signal: AbortSignal;
  onTotal?: (entries: number, bytes: number) => void;
  onEntry?: (name: string) => void;
  onBytes?: (n: number) => void;
  onSkip?: (name: string, reason: string) => void;
}

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/**
 * ZIP 항목 이름을 대상 폴더 기준 상대 가상 경로로 바꾼다. 안전하지 않으면 null.
 * 절대 경로, 드라이브 문자, `..` 구간, 제어 문자, 내부 폴더(.desk)를 거부한다.
 */
export function safeEntryPath(name: string): string | null {
  const unified = name.replace(/\\/g, "/");
  if (unified.startsWith("/") || /^[A-Za-z]:/.test(unified)) return null;
  try {
    const v = normalizeVirtualPath(unified);
    if (v === "/") return null;
    if ((v.split("/")[1] ?? "").toLowerCase() === RESERVED_DIR) return null;
    return v;
  } catch (err) {
    if (err instanceof PathError) return null;
    throw err;
  }
}

/** archive를 destDir(가상 경로) 안에 푼다. 대상 폴더가 루트 하위인지는 호출 전에 검증되어 있어야 한다. */
export async function extractZip(
  root: string,
  zipReal: string,
  destDirVirtual: string,
  policy: ConflictPolicy,
  progress: ExtractProgress,
  limits: ExtractLimits = DEFAULT_EXTRACT_LIMITS,
): Promise<{ files: number; skipped: number }> {
  const zip = await yauzl.openPromise(zipReal, {
    lazyEntries: true,
    autoClose: false,
    decodeStrings: false,
    validateEntrySizes: true,
  });
  let files = 0;
  let skipped = 0;
  try {
    if (zip.entryCount > limits.maxEntries) {
      throw new Error(`항목이 너무 많습니다 (${zip.entryCount}개, 최대 ${limits.maxEntries})`);
    }
    // 중앙 디렉터리의 선언 크기로 먼저 확인한다. 실제 해제 중에도 선언 크기를 넘으면 yauzl이 중단한다.
    const entries: yauzl.Entry[] = [];
    let declared = 0;
    for await (const entry of zip.eachEntry()) {
      entries.push(entry);
      declared += entry.uncompressedSize;
      if (declared > limits.maxTotalBytes) throw new Error("압축을 풀면 크기 제한을 넘습니다");
    }
    progress.onTotal?.(entries.length, declared);

    const skip = (name: string, reason: string) => {
      skipped++;
      progress.onSkip?.(name, reason);
    };

    for (const entry of entries) {
      progress.signal.throwIfAborted();
      const rawName = yauzl.getFileNameLowLevel(
        entry.generalPurposeBitFlag,
        entry.fileNameRaw,
        entry.extraFields,
        false,
      );
      progress.onEntry?.(rawName);
      const rel = safeEntryPath(rawName);
      if (rel === null) {
        skip(rawName, "안전하지 않은 경로");
        continue;
      }
      const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
      if ((mode & S_IFMT) === S_IFLNK) {
        skip(rawName, "심볼릭 링크");
        continue;
      }
      if (entry.isEncrypted()) {
        skip(rawName, "암호화된 항목");
        continue;
      }
      const isDir = rawName.endsWith("/") || rawName.endsWith("\\");
      const virtual = destDirVirtual === "/" ? rel : `${destDirVirtual}${rel}`;
      let target;
      try {
        target = await resolveSafePath(root, virtual, { follow: false });
      } catch (err) {
        if (err instanceof PathError) {
          skip(rawName, "안전하지 않은 경로");
          continue;
        }
        throw err;
      }
      if (isDir) {
        await mkdir(target.real, { recursive: true });
        continue;
      }
      await mkdir(path.dirname(target.real), { recursive: true });
      // 부모 폴더를 만든 뒤 한 번 더 확인한다 (중간에 링크가 끼어 있으면 OUTSIDE)
      await resolveSafePath(root, virtual, { follow: false });
      const decided = await resolveConflict(target.real, policy);
      if (decided === null) {
        skip(rawName, "이미 있음");
        progress.onBytes?.(entry.uncompressedSize);
        continue;
      }
      if (decided.replace) await rm(decided.dest, { recursive: true, force: true });
      const tmp = `${decided.dest}.desk-part`;
      const stream = await zip.openReadStreamPromise(entry);
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          progress.onBytes?.(chunk.length);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(stream, counter, createWriteStream(tmp, { flags: "wx" }), {
          signal: progress.signal,
        });
        await rename(tmp, decided.dest);
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
      const date = entry.getLastModDate();
      await utimes(decided.dest, date, date).catch(() => undefined);
      files++;
    }
  } finally {
    zip.close();
  }
  return { files, skipped };
}

/** 여러 항목을 ZIP 스트림으로 쓴다 (압축하기, 폴더 ZIP 다운로드). 루트 밖 링크와 내부 폴더는 넣지 않는다. */
export async function writeZip(
  root: string,
  items: Array<{ real: string; name: string }>,
  out: Writable,
  opts: {
    signal?: AbortSignal;
    onBytes?: (n: number) => void;
    onEntry?: (name: string) => void;
  } = {},
): Promise<void> {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const done = pipeline(archive, out);
  const abort = () => archive.abort();
  opts.signal?.addEventListener("abort", abort);
  try {
    for (const item of items) {
      for await (const w of walk(root, item.real, {
        ...(opts.signal ? { signal: opts.signal } : {}),
        skipNames: new Set([RESERVED_DIR]),
      })) {
        const name = w.rel === "" ? item.name : `${item.name}/${w.rel}`;
        opts.onEntry?.(name);
        if (w.stats.isDirectory()) {
          archive.append(Buffer.alloc(0), { name: `${name}/`, date: w.stats.mtime });
        } else if (w.stats.isFile()) {
          archive.file(w.real, { name, date: w.stats.mtime, mode: w.stats.mode & 0o777 });
          opts.onBytes?.(w.stats.size);
        }
        // 링크는 넣지 않는다 (대상 내용도 넣지 않는다)
      }
    }
    await archive.finalize();
    await done;
  } finally {
    opts.signal?.removeEventListener("abort", abort);
  }
}

/** ZIP 파일을 만든다. 임시 파일에 쓴 뒤 rename. 최종 가상 경로를 돌려준다. */
export async function compressTo(
  root: string,
  items: Array<{ real: string; name: string }>,
  destDirVirtual: string,
  zipName: string,
  policy: ConflictPolicy,
  opts: { signal: AbortSignal; onBytes?: (n: number) => void; onEntry?: (name: string) => void },
): Promise<string | null> {
  const target = await resolveSafePath(root, joinPath(destDirVirtual, zipName), { follow: false });
  const decided = await resolveConflict(target.real, policy);
  if (decided === null) return null;
  const tmp = path.join(
    root,
    RESERVED_DIR,
    "tmp",
    `${Date.now()}-${Math.random().toString(36).slice(2)}.zip`,
  );
  await mkdir(path.dirname(tmp), { recursive: true });
  try {
    await writeZip(root, items, createWriteStream(tmp), opts);
    if (decided.replace && (await pathExists(decided.dest)))
      await rm(decided.dest, { recursive: true });
    await rename(tmp, decided.dest);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return joinPath(destDirVirtual, path.basename(decided.dest));
}
