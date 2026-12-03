import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  isReservedPath,
  normalizeVirtualPath,
  PathError,
  validateNewName,
} from "../shared/paths.ts";
import { isInsideRoot, resolveSafePath, toVirtualPath } from "./safe-path.ts";

// T2.1 🔒 경로 검증 테스트

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof PathError ? err.code : "OTHER";
  }
}

async function asyncCodeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof PathError ? err.code : `OTHER:${String(err)}`;
  }
}

describe("normalizeVirtualPath", () => {
  it.each([
    ["", "/"],
    ["/", "/"],
    ["a", "/a"],
    ["/a/b", "/a/b"],
    ["//a///b//", "/a/b"],
    ["/a/./b/.", "/a/b"],
    ["/한글/폴더", "/한글/폴더"],
    ["/a b/c d.txt", "/a b/c d.txt"],
    ["/...", "/..."],
    ["/..foo", "/..foo"],
    ["/foo..", "/foo.."],
    ["/%2e%2e/x", "/%2e%2e/x"],
    ["/%252e%252e", "/%252e%252e"],
    ["/．．/x", "/．．/x"],
  ])("%j → %j", (input, expected) => {
    expect(normalizeVirtualPath(input)).toBe(expected);
  });

  it("유니코드를 NFC로 맞춘다 (macOS NFD 이름)", () => {
    const nfd = "/한글".normalize("NFD");
    expect(nfd).not.toBe("/한글");
    expect(normalizeVirtualPath(nfd)).toBe("/한글");
    expect(normalizeVirtualPath("/cafe\u0301")).toBe("/caf\u00e9");
  });

  it.each(["..", "/..", "/../etc/passwd", "/a/../../b", "/a/..", "a/../b", "/a/b/../../.."])(
    "상위 디렉터리 구간을 거부한다: %j",
    (input) => {
      expect(codeOf(() => normalizeVirtualPath(input))).toBe("INVALID");
    },
  );

  it.each([
    "/a\\..\\b",
    "\\..\\windows",
    "/a\u0000b",
    "/a\nb",
    "/a\rb",
    "/a\u001fb",
    "/a\u007fb",
    "/a\u0085b",
  ])("제어 문자와 백슬래시를 거부한다: %j", (input) => {
    expect(codeOf(() => normalizeVirtualPath(input))).toBe("INVALID");
  });

  it("문자열이 아니거나 너무 길면 거부한다", () => {
    expect(codeOf(() => normalizeVirtualPath(undefined))).toBe("INVALID");
    expect(codeOf(() => normalizeVirtualPath(["/a"]))).toBe("INVALID");
    expect(codeOf(() => normalizeVirtualPath(`/${"a".repeat(5000)}`))).toBe("INVALID");
    expect(codeOf(() => normalizeVirtualPath(`/${"가".repeat(90)}`))).toBe("INVALID"); // 270바이트
    expect(normalizeVirtualPath(`/${"가".repeat(85)}`)).toHaveLength(86);
  });
});

describe("isReservedPath", () => {
  it.each([
    ["/.desk", true],
    ["/.desk/trash", true],
    ["/.DESK/trash", true],
    ["/.Desk", true],
    ["/a/.desk", false],
    ["/.desktop", false],
    ["/", false],
  ])("%j → %j", (p, expected) => {
    expect(isReservedPath(p)).toBe(expected);
  });
});

describe("validateNewName", () => {
  it("일반 이름은 NFC로 돌려준다", () => {
    expect(validateNewName("보고서.md".normalize("NFD"))).toBe("보고서.md");
    expect(validateNewName(".hidden")).toBe(".hidden");
  });
  it.each([
    "",
    " ",
    ".",
    "..",
    "a/b",
    "a\\b",
    "a:b",
    "a*b",
    "a?b",
    'a"b',
    "a<b",
    "a|b",
    "a\u0000",
    "a.",
    "a ",
  ])("거부: %j", (name) => {
    expect(codeOf(() => validateNewName(name))).toBe("INVALID");
  });
});

describe("isInsideRoot", () => {
  const root = path.resolve("/srv/files");
  it.each([
    [root, true],
    [path.join(root, "a"), true],
    [path.join(root, "..foo"), true],
    [path.resolve("/srv/files2"), false],
    [path.resolve("/srv/files/../x"), false],
    [path.resolve("/srv"), false],
    [path.resolve("/"), false],
  ])("%s → %s", (target, expected) => {
    expect(isInsideRoot(root, target)).toBe(expected);
  });
});

describe("resolveSafePath (디스크)", () => {
  let base: string;
  let root: string;
  let outside: string;
  let canSymlinkFiles = true;

  beforeAll(async () => {
    base = await mkdtemp(path.join(tmpdir(), "desk-safe-"));
    root = path.join(base, "files");
    outside = path.join(base, "secret");
    await mkdir(path.join(root, "Docs", "sub"), { recursive: true });
    await mkdir(path.join(root, ".desk", "trash"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(root, "Docs", "a.txt"), "a");
    await writeFile(path.join(outside, "passwd"), "secret");
    // 디렉터리 링크는 Windows에서도 권한 없이 만들 수 있는 junction을 쓴다
    await symlink(outside, path.join(root, "evil-dir"), "junction");
    await symlink(path.join(root, "Docs"), path.join(root, "docs-link"), "junction");
    try {
      await symlink(path.join(outside, "passwd"), path.join(root, "evil-file"), "file");
      await symlink(path.join(root, "Docs", "a.txt"), path.join(root, "good-file"), "file");
      await symlink(path.join(root, "nope"), path.join(root, "broken"), "file");
    } catch {
      canSymlinkFiles = false; // Windows 일반 권한
    }
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("루트 하위 경로를 디스크 경로로 바꾼다", async () => {
    const r = await resolveSafePath(root, "/Docs/a.txt");
    expect(r.exists).toBe(true);
    expect(r.virtual).toBe("/Docs/a.txt");
    expect(await toVirtualPath(root, r.real)).toBe("/Docs/a.txt");
    expect((await resolveSafePath(root, "/")).exists).toBe(true);
  });

  it("없는 경로는 exists=false, mustExist면 NOT_FOUND", async () => {
    const r = await resolveSafePath(root, "/Docs/new/file.txt");
    expect(r.exists).toBe(false);
    expect(await toVirtualPath(root, r.real)).toBe("/Docs/new/file.txt");
    expect(await asyncCodeOf(resolveSafePath(root, "/nope", { mustExist: true }))).toBe(
      "NOT_FOUND",
    );
  });

  it("상위 디렉터리와 인코딩 우회를 막는다", async () => {
    expect(await asyncCodeOf(resolveSafePath(root, "/../secret/passwd"))).toBe("INVALID");
    expect(await asyncCodeOf(resolveSafePath(root, "/Docs/../../secret"))).toBe("INVALID");
    expect(await asyncCodeOf(resolveSafePath(root, "..\\secret"))).toBe("INVALID");
    // 퍼센트 인코딩은 풀지 않으므로 루트 안의 (없는) 파일 이름이 된다
    const enc = await resolveSafePath(root, "/%2e%2e/secret/passwd");
    expect(enc.exists).toBe(false);
    expect(isInsideRoot(root, enc.real) || enc.real.includes("%2e%2e")).toBe(true);
  });

  it("내부 폴더(.desk)는 대소문자와 관계없이 막는다", async () => {
    expect(await asyncCodeOf(resolveSafePath(root, "/.desk/trash"))).toBe("RESERVED");
    expect(await asyncCodeOf(resolveSafePath(root, "/.DESK"))).toBe("RESERVED");
    expect((await resolveSafePath(root, "/.desk/trash", { allowReserved: true })).exists).toBe(
      true,
    );
  });

  it("루트 밖을 가리키는 디렉터리 링크를 거부한다", async () => {
    expect(await asyncCodeOf(resolveSafePath(root, "/evil-dir"))).toBe("OUTSIDE");
    expect(await asyncCodeOf(resolveSafePath(root, "/evil-dir/passwd"))).toBe("OUTSIDE");
    expect(await asyncCodeOf(resolveSafePath(root, "/evil-dir/new.txt"))).toBe("OUTSIDE");
  });

  it("루트 안을 가리키는 링크는 허용한다", async () => {
    const r = await resolveSafePath(root, "/docs-link/a.txt");
    expect(r.exists).toBe(true);
    expect(await toVirtualPath(root, r.real)).toBe("/Docs/a.txt");
  });

  it("follow=false면 링크 자체를 가리킨다 (삭제/이름 변경용)", async () => {
    const r = await resolveSafePath(root, "/evil-dir", { follow: false });
    expect(r.exists).toBe(true);
    expect(await toVirtualPath(root, r.real)).toBe("/evil-dir");
    // 링크 아래로 내려가는 것은 여전히 막는다
    expect(await asyncCodeOf(resolveSafePath(root, "/evil-dir/passwd", { follow: false }))).toBe(
      "OUTSIDE",
    );
  });

  it("파일 링크: 밖은 거부, 안은 허용, 깨진 링크는 거부", async (ctx) => {
    if (!canSymlinkFiles) ctx.skip();
    expect(await asyncCodeOf(resolveSafePath(root, "/evil-file"))).toBe("OUTSIDE");
    expect((await resolveSafePath(root, "/good-file")).exists).toBe(true);
    expect(await asyncCodeOf(resolveSafePath(root, "/broken"))).toBe("OUTSIDE");
  });

  it("유니코드 정규화된 이름으로 같은 파일을 찾는다", async () => {
    await writeFile(path.join(root, "Docs", "한글.txt"), "x");
    const r = await resolveSafePath(root, "/Docs/한글.txt".normalize("NFD"));
    expect(r.exists).toBe(true);
  });
});
