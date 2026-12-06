import { describe, expect, it } from "vitest";
import { versionsSettingsSchema } from "../modules/core-modules.ts";
import { trackDecision } from "./policy.ts";

// T11.7: 대상/제외 (크기 상한, 제외 확장자/폴더 이름, 폴더별 끄기, 메모만 기록)

const defaults = versionsSettingsSchema.parse({});

describe("trackDecision", () => {
  it("tracks notes and small files by default", () => {
    expect(trackDecision("/Notes/a.md", 100, defaults).ok).toBe(true);
    expect(trackDecision("/Docs/report.docx", 10 * 1024 * 1024, defaults).ok).toBe(true);
  });

  it("skips large files, excluded extensions and folder names", () => {
    expect(trackDecision("/Docs/big.bin", 51 * 1024 * 1024, defaults).ok).toBe(false);
    expect(trackDecision("/Videos/clip.MP4", 10, defaults).ok).toBe(false);
    expect(trackDecision("/code/app/node_modules/x/index.js", 10, defaults).ok).toBe(false);
    // 파일 이름이 제외 폴더 이름과 같아도 파일은 기록한다
    expect(trackDecision("/code/node_modules", 10, defaults).ok).toBe(true);
  });

  it("honors per-folder off (with children) and the markdown-only mode", () => {
    const s = { ...defaults, disabledFolders: ["/Scratch/"] };
    expect(trackDecision("/Scratch/a.md", 1, s).ok).toBe(false);
    expect(trackDecision("/Scratch/deep/b.txt", 1, s).ok).toBe(false);
    expect(trackDecision("/Scratchpad/a.md", 1, s).ok).toBe(true);
    const md = { ...defaults, trackAllFiles: false };
    expect(trackDecision("/a.md", 1, md).ok).toBe(true);
    expect(trackDecision("/a.txt", 1, md).ok).toBe(false);
  });

  it("never tracks the internal folder and respects the master switch", () => {
    expect(trackDecision("/.desk/trash/x.md", 1, defaults).ok).toBe(false);
    expect(trackDecision("/.DESK/x.md", 1, defaults).ok).toBe(false);
    expect(trackDecision("/a.md", 1, { ...defaults, enabled: false }).ok).toBe(false);
  });
});
