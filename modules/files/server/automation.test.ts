import { describe, expect, it } from "vitest";
import { fileEventsOf, filesAutomation, globMatches, validateGlob } from "./automation.ts";

// 파일 변경 트리거 (T12.4): 경로 글롭 검증 🔒, 이벤트 종류, 디바운스

describe("validateGlob", () => {
  it("파일 볼륨 절대 경로만, .. / 보호 폴더 / 제어 문자 거부", () => {
    expect(validateGlob("/Inbox/**")).toBeNull();
    expect(validateGlob("/Docs/*.pdf")).toBeNull();
    expect(validateGlob("Inbox/**")).not.toBeNull();
    expect(validateGlob("/a/../b")).not.toBeNull();
    expect(validateGlob("/a/./b")).not.toBeNull();
    expect(validateGlob("/a\\b")).not.toBeNull();
    expect(validateGlob("/a\u0001")).not.toBeNull();
    expect(validateGlob("/.agent/**")).not.toBeNull();
  });
});

describe("globMatches", () => {
  it("*, **, ?, 폴더/", () => {
    expect(globMatches("/Inbox/**", "/Inbox/a/b.txt")).toBe(true);
    expect(globMatches("/Inbox/*", "/Inbox/a/b.txt")).toBe(false);
    expect(globMatches("/Inbox/*", "/Inbox/b.txt")).toBe(true);
    expect(globMatches("/Docs/**/*.pdf", "/Docs/x.pdf")).toBe(true);
    expect(globMatches("/Docs/**/*.pdf", "/Docs/y/z/x.pdf")).toBe(true);
    expect(globMatches("/Docs/**/*.pdf", "/Docs/x.pdf.txt")).toBe(false);
    expect(globMatches("/Inbox/", "/Inbox/q/w.md")).toBe(true);
    expect(globMatches("/a?c", "/abc")).toBe(true);
    expect(globMatches("/a.c", "/abc")).toBe(false);
    expect(globMatches("/**", "/.agent/skills/x/SKILL.md")).toBe(false);
  });
});

describe("files.changed 트리거", () => {
  const [trig] = filesAutomation(() => []).triggers ?? [];
  if (trig === undefined) throw new Error("no trigger");
  const cfg = trig.config.parse({ path: "/Inbox/**", events: ["add"], debounceSec: 5 });
  it("이벤트 종류와 경로로 거르고, 경로별로 디바운스한다", () => {
    const [add, change] = fileEventsOf({
      dirs: [],
      paths: [
        { path: "/Inbox/a.txt", event: "add" },
        { path: "/Inbox/a.txt", event: "change" },
        { path: "/Inbox/sub", event: "addDir" },
      ],
    });
    if (add === undefined || change === undefined) throw new Error("events");
    expect(trig.matches?.(cfg, add)).toBe(true);
    expect(trig.matches?.(cfg, change)).toBe(false);
    expect(trig.debounce?.(cfg, add)).toEqual({ key: "/Inbox/a.txt", ms: 5000 });
    expect(add.resource).toEqual({ kind: "file", id: "/Inbox/a.txt" });
    expect(trig.untrusted).toBe(true);
    expect(trig.config.safeParse({ path: "/../etc" }).success).toBe(false);
  });
});
