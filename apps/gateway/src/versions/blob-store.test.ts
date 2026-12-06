import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BlobIntegrityError, BlobStore, hashFile } from "./blob-store.ts";

// T11.2: 내용 주소 blob 저장 (원자적 쓰기, 해시 검증, zstd 왕복, ADR 046)

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

describe("BlobStore", () => {
  let dir: string;
  let store: BlobStore;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "desk-blob-"));
    store = new BlobStore(path.join(dir, "versions"));
    await store.init();
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("stores by content hash, compresses, and reads back", async () => {
    const src = path.join(dir, "a.md");
    const text = "# 회의록\n".repeat(500);
    await writeFile(src, text);
    const put = await store.putFile(src);
    expect(put.hash).toBe(sha(text));
    expect(put.size).toBe(Buffer.byteLength(text));
    expect(put.created).toBe(true);
    expect(put.storedSize).toBeLessThan(put.size / 5);
    expect(store.pathOf(put.hash)).toContain(path.join(put.hash.slice(0, 2), put.hash.slice(2, 4)));
    const back = await store.read(put.hash);
    expect(back.data.toString("utf8")).toBe(text);
    expect(back.truncated).toBe(false);
    expect((await hashFile(src)).hash).toBe(put.hash);
  });

  it("dedupes the same content and leaves no temp files", async () => {
    await writeFile(path.join(dir, "a"), "same");
    await writeFile(path.join(dir, "b"), "same");
    const a = await store.putFile(path.join(dir, "a"));
    const b = await store.putFile(path.join(dir, "b"));
    expect(b.hash).toBe(a.hash);
    expect(b.created).toBe(false);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(path.join(dir, "versions", "tmp"))).toEqual([]);
  });

  it("refuses corrupted blobs (hash mismatch) and does not restore them", async () => {
    await writeFile(path.join(dir, "a"), "original");
    const put = await store.putFile(path.join(dir, "a"));
    // 다른 내용을 같은 이름으로 바꿔 끼운다
    await writeFile(store.pathOf(put.hash), zstdCompressSync(Buffer.from("tampered")));
    await expect(store.read(put.hash)).rejects.toBeInstanceOf(BlobIntegrityError);
    const dest = path.join(dir, "restored");
    await writeFile(dest, "keep");
    await expect(store.restoreTo(put.hash, dest, path.join(dir, "tmp"))).rejects.toBeInstanceOf(
      BlobIntegrityError,
    );
    expect(await readFile(dest, "utf8")).toBe("keep");
  });

  it("truncates reads at the limit and rejects malformed hashes", async () => {
    await writeFile(path.join(dir, "a"), "x".repeat(1000));
    const put = await store.putFile(path.join(dir, "a"));
    const r = await store.read(put.hash, 10);
    expect(r.data.length).toBe(10);
    expect(r.truncated).toBe(true);
    expect(() => store.pathOf("../../etc/passwd")).toThrow(/형식/);
  });

  it("restores atomically and lists/purges", async () => {
    await writeFile(path.join(dir, "a"), "v1");
    const put = await store.putFile(path.join(dir, "a"));
    const dest = path.join(dir, "out.txt");
    await store.restoreTo(put.hash, dest, path.join(dir, "tmp"));
    expect(await readFile(dest, "utf8")).toBe("v1");
    const listed: string[] = [];
    for await (const b of store.list()) listed.push(b.hash);
    expect(listed).toEqual([put.hash]);
    await store.purge();
    expect(await store.has(put.hash)).toBe(false);
  });
});
