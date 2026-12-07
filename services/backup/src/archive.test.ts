import { describe, expect, it } from "vitest";
import { checkListingLine, isAllowedArchiveName, ListingChecker } from "./archive.ts";

// 업로드한 아카이브 검사 (T14.10) 🔒: 일반 파일/폴더, restic 저장소 구조 이름만 허용한다

const H = "a".repeat(64);
const line = (perm: string, name: string, size = 10) =>
  `${perm} 1000/1000 ${size} 2026-12-08 10:00 ${name}`;

describe("아카이브 목록 검사", () => {
  it("restic 저장소 구조와 매니페스트는 허용", () => {
    for (const n of [
      "desk-archive.json",
      "repo/",
      "repo/config",
      "repo/keys/",
      `repo/keys/${H}`,
      `repo/index/${H}`,
      `repo/snapshots/${H}`,
      "repo/data/",
      "repo/data/0b/",
      `repo/data/0b/${H}`,
    ])
      expect(isAllowedArchiveName(n)).toBe(true);
    expect(checkListingLine(line("-rw-r--r--", "repo/config")).type).toBe("file");
    expect(checkListingLine(line("drwx------", "repo/data/0b/", 0)).type).toBe("dir");
  });

  it("경로 탈출/절대 경로/다른 이름은 거부", () => {
    for (const n of [
      "../etc/passwd",
      "/etc/passwd",
      "repo/../x",
      "repo/data/zz/x",
      "repo/config2",
      "other.txt",
      "./repo/config",
    ])
      expect(() => checkListingLine(line("-rw-r--r--", n))).toThrow(/.+/);
  });

  it("링크, 하드링크, 장치 파일은 거부", () => {
    expect(() =>
      checkListingLine(`lrwxrwxrwx 1000/1000 0 2026-12-08 10:00 repo/config -> /etc/passwd`),
    ).toThrow(/.+/);
    expect(() => checkListingLine(line("hrw-r--r--", "repo/config"))).toThrow(/.+/);
    expect(() => checkListingLine(line("crw-r--r--", "repo/config"))).toThrow(/.+/);
  });

  it("폴더 이름의 파일, 파일 이름의 폴더는 거부", () => {
    expect(() => checkListingLine(line("drwx------", "repo/config"))).toThrow(/.+/);
    expect(() => checkListingLine(line("-rw-r--r--", "repo/data/"))).toThrow(/.+/);
  });

  it("매니페스트와 저장소 설정이 모두 있어야 한다", () => {
    const c = new ListingChecker();
    c.add(line("-rw-r--r--", "desk-archive.json", 600));
    expect(() => c.finish()).toThrow(/저장소/);
    c.add(line("-r--------", "repo/config", 155));
    c.finish();
    const big = new ListingChecker();
    expect(() => big.add(line("-rw-r--r--", "desk-archive.json", 10 * 1024 * 1024))).toThrow(/.+/);
    expect(() => new ListingChecker().finish()).toThrow(/매니페스트/);
  });
});
