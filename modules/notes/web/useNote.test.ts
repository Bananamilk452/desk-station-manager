import { ApiRequestError } from "@desk/module-sdk/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteStore, SAVE_DELAY_MS, type NoteApi } from "./useNote.ts";

// T2.29 디바운스 저장 + 충돌 감지, T2.30 외부 수정 감지

const tag = (s: string) => `etag:${s}`;

function fakeDisk(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const saves: Array<{ path: string; content: string }> = [];
  const api: NoteApi = {
    read: (path) => {
      const c = files.get(path);
      if (c === undefined) return Promise.reject(new ApiRequestError(404, "NOT_FOUND", "없음"));
      return Promise.resolve({ path, content: c, etag: tag(c), mtime: 1 });
    },
    save: (path, content, baseEtag) => {
      const cur = files.get(path);
      if ((cur === undefined ? null : tag(cur)) !== baseEtag) {
        return Promise.reject(new ApiRequestError(409, "CONFLICT", "다른 곳에서 수정"));
      }
      files.set(path, content);
      saves.push({ path, content });
      return Promise.resolve({ etag: tag(content), mtime: 2 });
    },
  };
  return { files, saves, api };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("NoteStore", () => {
  it("입력이 멈추면 한 번만 저장한다 (디바운스)", async () => {
    const disk = fakeDisk({ "a.md": "A" });
    const s = new NoteStore(disk.api);
    await s.open("a.md");
    expect(s.getSnapshot()).toMatchObject({ content: "A", status: "saved" });
    s.setContent("A1");
    s.setContent("A12");
    s.setContent("A123");
    expect(s.getSnapshot().status).toBe("dirty");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    expect(disk.saves).toEqual([{ path: "a.md", content: "A123" }]);
    expect(s.getSnapshot().status).toBe("saved");
  });

  it("다른 곳에서 바뀐 뒤 저장하면 충돌, 내 내용으로 덮어쓰기", async () => {
    const disk = fakeDisk({ "a.md": "A" });
    const s = new NoteStore(disk.api);
    await s.open("a.md");
    disk.files.set("a.md", "SMB 수정");
    s.setContent("웹 수정");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    expect(s.getSnapshot()).toMatchObject({ status: "conflict", externalChange: true });
    expect(disk.files.get("a.md")).toBe("SMB 수정");
    await s.overwriteDisk();
    expect(disk.files.get("a.md")).toBe("웹 수정");
    expect(s.getSnapshot()).toMatchObject({ status: "saved", externalChange: false });
  });

  it("충돌 해결: 바뀐 내용 불러오기", async () => {
    const disk = fakeDisk({ "a.md": "A" });
    const s = new NoteStore(disk.api);
    await s.open("a.md");
    disk.files.set("a.md", "B");
    s.setContent("mine");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    await s.reloadFromDisk();
    expect(s.getSnapshot()).toMatchObject({ content: "B", status: "saved" });
  });

  it("외부 수정 알림: 편집 중이 아니면 다시 읽고, 편집 중이면 충돌, 내 저장이면 무시", async () => {
    const disk = fakeDisk({ "a.md": "A" });
    const s = new NoteStore(disk.api);
    await s.open("a.md");
    expect(await s.onDiskChanged()).toBe("same");
    disk.files.set("a.md", "external");
    expect(await s.onDiskChanged()).toBe("reloaded");
    expect(s.getSnapshot().content).toBe("external");
    s.setContent("typing");
    disk.files.set("a.md", "external 2");
    expect(await s.onDiskChanged()).toBe("conflict");
    expect(s.getSnapshot().status).toBe("conflict");
  });

  it("다른 메모로 바꾸면 남은 변경을 먼저 저장한다", async () => {
    const disk = fakeDisk({ "a.md": "A", "b.md": "B" });
    const s = new NoteStore(disk.api);
    await s.open("a.md");
    s.setContent("A 수정");
    await s.open("b.md");
    expect(disk.files.get("a.md")).toBe("A 수정");
    expect(s.getSnapshot()).toMatchObject({ path: "b.md", content: "B" });
  });
});
