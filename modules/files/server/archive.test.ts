import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractZip, safeEntryPath, writeZip } from "./archive.ts";
import { buildZip } from "./test-zip.ts";

// T2.10 🔒 zip slip 방지 테스트

describe("safeEntryPath", () => {
  it.each([
    ["a.txt", "/a.txt"],
    ["dir/b.txt", "/dir/b.txt"],
    ["dir/", "/dir"],
    ["./x/./y", "/x/y"],
    ["win\\style\\c.txt", "/win/style/c.txt"],
    ["한글/파일.txt", "/한글/파일.txt"],
  ])("%j → %j", (name, expected) => {
    expect(safeEntryPath(name)).toBe(expected);
  });

  it.each([
    "../evil.txt",
    "a/../../evil.txt",
    "..\\evil.txt",
    "dir/..\\..\\evil.txt",
    "/etc/passwd",
    "\\windows\\evil",
    "C:/evil.txt",
    "c:evil.txt",
    "a\u0000b",
    ".desk/trash/x",
    ".DESK/x",
    "",
    "/",
  ])("거부: %j", (name) => {
    expect(safeEntryPath(name)).toBeNull();
  });
});

function progress() {
  const skipped: string[] = [];
  return {
    skipped,
    p: {
      signal: new AbortController().signal,
      onSkip: (name: string) => skipped.push(name),
    },
  };
}

describe("extractZip", () => {
  let base: string;
  let root: string;

  beforeEach(async () => {
    base = await mkdtemp(path.join(tmpdir(), "desk-zip-"));
    root = path.join(base, "files");
    await mkdir(path.join(root, "out"), { recursive: true });
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  async function zipAt(name: string, entries: Parameters<typeof buildZip>[0]) {
    const p = path.join(root, name);
    await writeFile(p, buildZip(entries));
    return p;
  }

  it("정상 항목을 대상 폴더에 푼다", async () => {
    const z = await zipAt("ok.zip", [
      { name: "a.txt", data: "A" },
      { name: "sub/", mode: 0o40755 },
      { name: "sub/b.txt", data: "B" },
      { name: "한글.txt", data: "가" },
    ]);
    const { p } = progress();
    const r = await extractZip(root, z, "/out", "rename", p);
    expect(r).toEqual({ files: 3, skipped: 0 });
    expect(await readFile(path.join(root, "out", "sub", "b.txt"), "utf8")).toBe("B");
    expect(await readFile(path.join(root, "out", "한글.txt"), "utf8")).toBe("가");
  });

  it("경로 탈출 항목은 건너뛰고 루트 밖에 아무것도 만들지 않는다", async () => {
    const z = await zipAt("evil.zip", [
      { name: "../escape1.txt", data: "x" },
      { name: "out2/../../escape2.txt", data: "x" },
      { name: "/abs.txt", data: "x" },
      { name: "..\\escape3.txt", data: "x" },
      { name: "C:/escape4.txt", data: "x" },
      { name: ".desk/trash/x.txt", data: "x" },
      { name: "safe.txt", data: "ok" },
    ]);
    const { p, skipped } = progress();
    const r = await extractZip(root, z, "/out", "rename", p);
    expect(r.files).toBe(1);
    expect(skipped).toHaveLength(6);
    expect((await readdir(base)).toSorted()).toEqual(["files"]);
    expect((await readdir(root)).toSorted()).toEqual(["evil.zip", "out"]);
    expect(await readdir(path.join(root, "out"))).toEqual(["safe.txt"]);
  });

  it("심볼릭 링크 항목은 만들지 않는다", async () => {
    const z = await zipAt("link.zip", [
      { name: "link", data: "/etc/passwd", mode: 0o120777 },
      { name: "link/inner.txt", data: "x" },
    ]);
    const { p, skipped } = progress();
    await extractZip(root, z, "/out", "rename", p);
    expect(skipped).toContain("link");
    // link/inner.txt는 일반 폴더 link 아래에 만들어진다 (링크를 따라가지 않음)
    expect(await readFile(path.join(root, "out", "link", "inner.txt"), "utf8")).toBe("x");
  });

  it("대상 폴더 안의 링크를 통해 밖으로 쓰지 않는다", async () => {
    const outside = path.join(base, "outside");
    await mkdir(outside);
    await symlink(outside, path.join(root, "out", "jump"), "junction");
    const z = await zipAt("via-link.zip", [{ name: "jump/pwned.txt", data: "x" }]);
    const { p, skipped } = progress();
    const r = await extractZip(root, z, "/out", "rename", p);
    expect(r.files).toBe(0);
    expect(skipped).toEqual(["jump/pwned.txt"]);
    expect(await readdir(outside)).toEqual([]);
  });

  it("항목 수/크기 제한을 넘으면 중단한다 (압축 폭탄)", async () => {
    const z = await zipAt("bomb.zip", [
      { name: "a", data: "x".repeat(1000) },
      { name: "b", data: "x".repeat(1000) },
    ]);
    const { p } = progress();
    await expect(
      extractZip(root, z, "/out", "rename", p, { maxEntries: 1, maxTotalBytes: 1e9 }),
    ).rejects.toThrow(/항목이 너무 많습니다/);
    await expect(
      extractZip(root, z, "/out", "rename", p, { maxEntries: 10, maxTotalBytes: 1500 }),
    ).rejects.toThrow(/크기 제한/);
  });

  it("충돌 정책: skip / rename / overwrite", async () => {
    await writeFile(path.join(root, "out", "a.txt"), "old");
    const z = await zipAt("c.zip", [{ name: "a.txt", data: "new" }]);
    await extractZip(root, z, "/out", "skip", progress().p);
    expect(await readFile(path.join(root, "out", "a.txt"), "utf8")).toBe("old");
    await extractZip(root, z, "/out", "rename", progress().p);
    expect(await readFile(path.join(root, "out", "a (2).txt"), "utf8")).toBe("new");
    await extractZip(root, z, "/out", "overwrite", progress().p);
    expect(await readFile(path.join(root, "out", "a.txt"), "utf8")).toBe("new");
  });
});

describe("writeZip", () => {
  it("폴더를 압축하고 다시 풀면 같은 내용이다", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "desk-zipw-"));
    const root = path.join(base, "files");
    try {
      await mkdir(path.join(root, "src", "deep"), { recursive: true });
      await mkdir(path.join(root, "dest"));
      await writeFile(path.join(root, "src", "x.txt"), "X");
      await writeFile(path.join(root, "src", "deep", "y.txt"), "Y");
      const zipPath = path.join(root, "out.zip");
      await writeZip(
        root,
        [{ real: path.join(root, "src"), name: "src" }],
        createWriteStream(zipPath),
      );
      await extractZip(root, zipPath, "/dest", "rename", { signal: new AbortController().signal });
      expect(await readFile(path.join(root, "dest", "src", "deep", "y.txt"), "utf8")).toBe("Y");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
