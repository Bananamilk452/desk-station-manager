import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChangedEvent } from "../shared/types.ts";
import { Thumbnailer } from "./thumbs.ts";
import { FileWatcher } from "./watcher.ts";

let base: string;
let root: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "desk-tw-"));
  root = path.join(base, "files");
  await mkdir(root, { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true, maxRetries: 3 });
});

describe("Thumbnailer (T2.9)", () => {
  it("이미지 썸네일을 WebP로 만들고 캐시한다", async () => {
    const img = path.join(root, "big.png");
    await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#f8c8dc" } })
      .png()
      .toFile(img);
    const thumbs = new Thumbnailer(path.join(base, "cache"));
    const out = await thumbs.get(img, 256);
    expect(out).not.toBeNull();
    const meta = await sharp(out ?? Buffer.alloc(0)).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(256);
    expect(meta.height).toBe(171);
    // 두 번째는 캐시에서
    expect((await thumbs.get(img, 256))?.equals(out ?? Buffer.alloc(0))).toBe(true);
  });

  it("지원하지 않는 형식은 null", async () => {
    const txt = path.join(root, "a.txt");
    await writeFile(txt, "x");
    expect(await new Thumbnailer(path.join(base, "cache")).get(txt, 128)).toBeNull();
  });
});

describe("FileWatcher (T2.11)", () => {
  it("파일 추가/변경을 묶어서 알리고 내부 폴더는 무시한다", async () => {
    const batches: ChangedEvent[] = [];
    const watcher = new FileWatcher({
      root,
      usePolling: false,
      onBatch: (b) => batches.push(b),
      onError: () => {},
    });
    await watcher.start();
    try {
      await mkdir(path.join(root, ".desk"), { recursive: true });
      await writeFile(path.join(root, ".desk", "ignored.txt"), "x");
      await mkdir(path.join(root, "Notes"));
      await writeFile(path.join(root, "Notes", "n.md"), "# hi");
      for (
        let i = 0;
        i < 100 && !batches.some((b) => b.paths.some((p) => p.path === "/Notes/n.md"));
        i++
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const all = batches.flatMap((b) => b.paths.map((p) => p.path));
      expect(all).toContain("/Notes/n.md");
      expect(all.some((p) => p.startsWith("/.desk"))).toBe(false);
      expect(batches.flatMap((b) => b.dirs)).toContain("/Notes");
    } finally {
      await watcher.stop();
    }
  });
});
