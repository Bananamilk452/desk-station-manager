import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notesConnector } from "./search.ts";
import { Vault } from "./vault.ts";

// notes 검색 커넥터 (T5.7)

let base: string;
let vault: Vault;
const settings = () => Promise.resolve({ vaultPath: "/Notes", attachmentsFolder: "attachments" });

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "desk-notes-search-"));
  await mkdir(path.join(base, "Notes", "업무"), { recursive: true });
  await mkdir(path.join(base, "Notes", ".obsidian"), { recursive: true });
  await mkdir(path.join(base, "Other"), { recursive: true });
  await writeFile(
    path.join(base, "Notes", "업무", "회의.md"),
    "---\ntitle: 주간 회의록\ntags: [업무]\n---\n# 안건\n검색 기능 #배포",
  );
  await writeFile(path.join(base, "Notes", "그냥.md"), "제목 없는 메모");
  await writeFile(path.join(base, "Notes", ".obsidian", "x.md"), "숨김");
  await writeFile(path.join(base, "Other", "밖.md"), "볼트 밖");
  vault = new Vault(base);
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("notesConnector", () => {
  it("scan은 볼트 안 메모를 파일 볼륨 경로로 돌려준다", async () => {
    const ids: string[] = [];
    for await (const b of notesConnector(vault, settings).scan()) ids.push(...b);
    expect(ids.toSorted()).toEqual(["/Notes/그냥.md", "/Notes/업무/회의.md"]);
  });

  it("프론트매터 제목과 태그를 쓰고, 볼트 밖/숨김/메모 아닌 경로는 뺀다", async () => {
    const docs = await notesConnector(vault, settings).load([
      "/Notes/업무/회의.md",
      "/Other/밖.md",
      "/Notes/.obsidian/x.md",
      "/Notes/업무",
      "/Notes/없음.md",
    ]);
    expect(docs).toHaveLength(1);
    const d = docs[0];
    expect(d?.title).toBe("주간 회의록");
    expect(d?.body).toContain("검색 기능");
    expect(d?.body).not.toContain("title:");
    expect(d?.meta?.["tags"]).toEqual(expect.arrayContaining(["업무", "배포"]));
    expect(d?.uri).toBe(`/app/notes?path=${encodeURIComponent("/Notes/업무/회의.md")}`);
  });
});
