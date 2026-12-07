import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createZstdCompress, createZstdDecompress } from "node:zlib";

// 내용 주소 blob 저장소 (T11.2, ADR 046). blob = 원본 SHA-256, zstd로 압축해 versions-data 볼륨에 둔다.
// - 쓰기: 임시 파일에 압축하며 해시를 다시 계산 → fsync → rename (원자적)
// - 읽기: 풀면서 해시를 계산하고 끝에서 비교한다. 다르면 BlobIntegrityError

export const BLOB_CODEC = "zstd";
const HASH_RE = /^[0-9a-f]{64}$/;

export class BlobIntegrityError extends Error {
  override name = "BlobIntegrityError";
}

export interface StoredBlob {
  hash: string;
  size: number;
  storedSize: number;
  /** 이미 있던 blob이면 false */
  created: boolean;
}

/** 해시와 크기를 세며 그대로 흘려보낸다 */
function hashTap(): Transform & { digest: () => { hash: string; size: number } } {
  const h = createHash("sha256");
  let size = 0;
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      h.update(chunk);
      size += chunk.length;
      cb(null, chunk);
    },
  });
  return Object.assign(t, { digest: () => ({ hash: h.digest("hex"), size }) });
}

/** 파일 하나의 SHA-256 (내용을 메모리에 다 올리지 않는다) */
export async function hashFile(file: string): Promise<{ hash: string; size: number }> {
  const h = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    const b = chunk instanceof Buffer ? chunk : Buffer.from(String(chunk));
    h.update(b);
    size += b.length;
  }
  return { hash: h.digest("hex"), size };
}

export class BlobStore {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  get dir(): string {
    return this.#dir;
  }

  async init(): Promise<void> {
    await mkdir(path.join(this.#dir, "blobs"), { recursive: true, mode: 0o700 });
    await mkdir(path.join(this.#dir, "tmp"), { recursive: true, mode: 0o700 });
    // 지난 실행에서 남은 임시 파일
    for (const name of await readdir(path.join(this.#dir, "tmp")).catch(() => [])) {
      await rm(path.join(this.#dir, "tmp", name), { force: true });
    }
  }

  pathOf(hash: string): string {
    if (!HASH_RE.test(hash)) throw new Error("blob 해시 형식 오류");
    return path.join(this.#dir, "blobs", hash.slice(0, 2), hash.slice(2, 4), `${hash}.zst`);
  }

  async has(hash: string): Promise<boolean> {
    try {
      await stat(this.pathOf(hash));
      return true;
    } catch {
      return false;
    }
  }

  async storedSize(hash: string): Promise<number | null> {
    try {
      return (await stat(this.pathOf(hash))).size;
    } catch {
      return null;
    }
  }

  /**
   * 파일 내용을 저장한다. 같은 내용이 이미 있으면 다시 쓰지 않는다. 읽는 동안 파일이 바뀌어도 저장한 내용의
   * 해시를 돌려준다(압축하면서 계산한 값).
   */
  async putFile(file: string): Promise<StoredBlob> {
    const tmp = path.join(this.#dir, "tmp", randomUUID());
    const tap = hashTap();
    try {
      await pipeline(
        createReadStream(file),
        tap,
        createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 3 } }),
        createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
      );
      // rename 전에 디스크에 내려 둔다 (전원이 나가도 빈 blob이 남지 않게)
      const fh = await open(tmp, "r+");
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
      const { hash, size } = tap.digest();
      const dest = this.pathOf(hash);
      if (await this.has(hash)) {
        await rm(tmp, { force: true });
        return { hash, size, storedSize: (await this.storedSize(hash)) ?? 0, created: false };
      }
      await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      const storedSize = (await stat(tmp)).size;
      await rename(tmp, dest);
      return { hash, size, storedSize, created: true };
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  /**
   * 원본 내용 스트림. 끝까지 읽으면 해시를 비교하고 다르면 스트림이 BlobIntegrityError로 끝난다.
   * 없으면 ENOENT.
   */
  async open(hash: string): Promise<Readable> {
    const file = this.pathOf(hash);
    await stat(file);
    const h = createHash("sha256");
    // flush에서 비교하므로 소비자는 해시가 맞을 때만 정상 끝(end)을 본다
    const verify = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        h.update(chunk);
        cb(null, chunk);
      },
      flush(cb) {
        cb(h.digest("hex") === hash ? null : new BlobIntegrityError("버전 내용이 손상되었습니다"));
      },
    });
    pipeline(createReadStream(file), createZstdDecompress(), verify).catch(() => undefined);
    return verify;
  }

  /** 원본 내용 전체 (상한을 넘으면 앞부분만, truncated=true). 해시 검사는 다 읽었을 때만 한다 */
  async read(
    hash: string,
    limit = Number.POSITIVE_INFINITY,
  ): Promise<{ data: Buffer; truncated: boolean }> {
    const stream = await this.open(hash);
    const parts: Buffer[] = [];
    let total = 0;
    let truncated = false;
    for await (const chunk of stream) {
      const b = chunk instanceof Buffer ? chunk : Buffer.from(String(chunk));
      if (total + b.length > limit) {
        parts.push(b.subarray(0, limit - total));
        total = limit;
        truncated = true;
        stream.destroy();
        break;
      }
      parts.push(b);
      total += b.length;
    }
    return { data: Buffer.concat(parts), truncated };
  }

  /** blob 내용을 dest에 쓴다 (임시 파일 + rename). 해시가 맞을 때만 바꿔 끼운다 */
  async restoreTo(hash: string, dest: string, tmpDir: string): Promise<void> {
    await mkdir(tmpDir, { recursive: true });
    const tmp = path.join(tmpDir, `restore-${randomUUID()}`);
    try {
      await pipeline(await this.open(hash), createWriteStream(tmp, { flags: "wx" }));
      await rename(tmp, dest);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  async remove(hash: string): Promise<void> {
    await rm(this.pathOf(hash), { force: true });
  }

  /** 디스크의 모든 blob 해시와 수정 시각 (참조 없는 파일 정리용) */
  async *list(): AsyncGenerator<{ hash: string; mtimeMs: number }> {
    const root = path.join(this.#dir, "blobs");
    for (const a of await readdir(root).catch(() => [])) {
      for (const b of await readdir(path.join(root, a)).catch(() => [])) {
        for (const name of await readdir(path.join(root, a, b)).catch(() => [])) {
          const hash = name.replace(/\.zst$/, "");
          if (!HASH_RE.test(hash)) continue;
          const s = await stat(path.join(root, a, b, name)).catch(() => null);
          if (s !== null) yield { hash, mtimeMs: s.mtimeMs };
        }
      }
    }
  }

  /** 저장소 전체를 비운다 (재인증 후) */
  async purge(): Promise<void> {
    await rm(path.join(this.#dir, "blobs"), { recursive: true, force: true });
    await rm(path.join(this.#dir, "tmp"), { recursive: true, force: true });
    await this.init();
  }
}
