import { spawn } from "node:child_process";
import type sharpModule from "sharp";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { THUMB_IMAGE_EXT, THUMB_VIDEO_EXT } from "../shared/kinds.ts";
import { extName } from "../shared/paths.ts";

// 썸네일 (T2.9): 이미지는 sharp, 영상은 ffmpeg로 프레임 하나를 뽑아 sharp로 줄인다. WebP로 캐시 디렉터리에 저장한다.
// 캐시 키는 디스크 경로 + 크기 + mtime + 요청 크기라서 파일이 바뀌면 자동으로 새로 만든다.

export const THUMB_SIZES = [128, 256, 512] as const;
const MAX_SOURCE_BYTES = 512 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 15_000;

type Sharp = typeof sharpModule;

export class Thumbnailer {
  readonly #dir: string;
  #sharp: Promise<Sharp | null> | null = null;
  #ffmpeg: Promise<boolean> | null = null;
  #running = 0;
  readonly #queue: Array<() => void> = [];
  readonly #concurrency: number;

  constructor(cacheDir: string, concurrency = 2) {
    this.#dir = path.join(cacheDir, "thumbs");
    this.#concurrency = concurrency;
  }

  #loadSharp(): Promise<Sharp | null> {
    this.#sharp ??= import("sharp").then(
      (m) => {
        m.default.cache(false);
        m.default.concurrency(1);
        return m.default;
      },
      () => null,
    );
    return this.#sharp;
  }

  hasFfmpeg(): Promise<boolean> {
    this.#ffmpeg ??= new Promise((resolve) => {
      const p = spawn("ffmpeg", ["-version"], { stdio: "ignore" });
      p.on("error", () => resolve(false));
      p.on("exit", (code) => resolve(code === 0));
    });
    return this.#ffmpeg;
  }

  async #slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#running >= this.#concurrency) {
      await new Promise<void>((resolve) => this.#queue.push(resolve));
    }
    this.#running++;
    try {
      return await fn();
    } finally {
      this.#running--;
      this.#queue.shift()?.();
    }
  }

  /** 썸네일 WebP 바이트. 만들 수 없으면 null */
  async get(real: string, size: number): Promise<Buffer | null> {
    const ext = extName(real);
    const isImage = THUMB_IMAGE_EXT.has(ext);
    const isVideo = THUMB_VIDEO_EXT.has(ext);
    if (!isImage && !isVideo) return null;
    const s = await stat(real);
    if (!s.isFile() || s.size > MAX_SOURCE_BYTES) return null;
    const key = createHash("sha256")
      .update(`${real}\0${s.size}\0${s.mtimeMs}\0${size}`)
      .digest("hex");
    const file = path.join(this.#dir, key.slice(0, 2), `${key}.webp`);
    try {
      return await readFile(file);
    } catch {
      // 캐시 없음
    }
    const sharp = await this.#loadSharp();
    if (sharp === null) return null;
    const out = await this.#slot(async () => {
      let input: Buffer | string = real;
      if (isVideo) {
        if (!(await this.hasFfmpeg())) return null;
        const frame = await extractFrame(real);
        if (frame === null) return null;
        input = frame;
      }
      return sharp(input, { failOn: "none", animated: false, limitInputPixels: 100_000_000 })
        .rotate()
        .resize(size, size, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer();
    }).catch(() => null);
    if (out === null) return null;
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, out);
    await rename(tmp, file).catch(() => rm(tmp, { force: true }));
    return out;
  }
}

/** ffmpeg로 1초 지점(짧으면 첫 프레임) 한 장을 PNG로 뽑는다 */
function extractFrame(real: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    // 인자 배열로 넘기므로 셸 해석이 없다. 파일 이름이 `-`로 시작해도 앞에 `file:`을 붙여 옵션으로 오인하지 않게 한다.
    const p = spawn(
      "ffmpeg",
      [
        "-v",
        "error",
        "-ss",
        "1",
        "-i",
        `file:${real}`,
        "-frames:v",
        "1",
        "-vf",
        "scale=640:-2",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "pipe:1",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const chunks: Buffer[] = [];
    let total = 0;
    const timer = setTimeout(() => p.kill("SIGKILL"), FFMPEG_TIMEOUT_MS);
    p.stdout.on("data", (c: Buffer) => {
      total += c.length;
      if (total > 20 * 1024 * 1024) p.kill("SIGKILL");
      else chunks.push(c);
    });
    p.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    p.on("close", () => {
      clearTimeout(timer);
      resolve(total > 0 ? Buffer.concat(chunks) : null);
    });
  });
}
