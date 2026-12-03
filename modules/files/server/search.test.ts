import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifySearch } from "./index.ts";
import { filesConnector, MAX_TEXT_BYTES } from "./search.ts";
import { createFakeCtx, type FakeCtx } from "./test-ctx.ts";

// files 검색 커넥터 (T5.7)

let ctx: FakeCtx;
let root: string;

async function collect(batches: AsyncIterable<string[]>): Promise<string[]> {
  const out: string[] = [];
  for await (const b of batches) out.push(...b);
  return out.toSorted();
}

beforeEach(async () => {
  ctx = await createFakeCtx();
  root = path.join(ctx.paths.data, "files");
  await mkdir(path.join(root, "문서", "하위"), { recursive: true });
  await mkdir(path.join(root, ".desk", "trash"), { recursive: true });
  await writeFile(path.join(root, "문서", "회의록.txt"), "검색 기능 일정 논의");
  await writeFile(path.join(root, "문서", "하위", "노트.md"), "# 메모 내용");
  await writeFile(path.join(root, "문서", "사진.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
  await writeFile(path.join(root, "문서", "큰파일.log"), "x".repeat(MAX_TEXT_BYTES + 1));
  await writeFile(path.join(root, "문서", "바이너리.txt"), Buffer.from([0x61, 0, 0x62]));
  await writeFile(path.join(root, ".desk", "trash", "secret.txt"), "숨김");
});
afterEach(async () => {
  await ctx.cleanup();
});

describe("filesConnector", () => {
  it("scan은 내부 폴더(.desk)를 빼고 모든 파일/폴더를 돌려준다", async () => {
    const all = await collect(filesConnector(root).scan());
    expect(all).toEqual(
      [
        "/문서",
        "/문서/하위",
        "/문서/회의록.txt",
        "/문서/하위/노트.md",
        "/문서/사진.png",
        "/문서/큰파일.log",
        "/문서/바이너리.txt",
      ].toSorted(),
    );
  });

  it("텍스트 파일은 내용까지, 나머지는 이름과 경로만 넣는다", async () => {
    const docs = await filesConnector(root).load([
      "/문서/회의록.txt",
      "/문서/하위/노트.md",
      "/문서/사진.png",
      "/문서/큰파일.log",
      "/문서/바이너리.txt",
      "/문서",
    ]);
    const by = new Map(docs.map((d) => [d.externalId, d]));
    expect(by.get("/문서/회의록.txt")?.body).toContain("검색 기능 일정");
    expect(by.get("/문서/회의록.txt")?.uri).toBe(`/app/files?path=${encodeURIComponent("/문서")}`);
    // .md 내용은 notes 커넥터가 맡는다
    expect(by.get("/문서/하위/노트.md")?.body).toBe("/문서/하위/노트.md");
    expect(by.get("/문서/사진.png")?.body).toBe("/문서/사진.png");
    expect(by.get("/문서/큰파일.log")?.body).toBe("/문서/큰파일.log");
    expect(by.get("/문서/바이너리.txt")?.body).toBe("/문서/바이너리.txt");
    expect(by.get("/문서")?.meta).toEqual({ path: "/문서", isDir: true });
    expect(by.get("/문서")?.uri).toBe(`/app/files?path=${encodeURIComponent("/문서")}`);
  });

  it("없는 파일, 내부 폴더, 볼륨 밖 경로, 심볼릭 링크는 문서를 만들지 않는다 (삭제로 처리)", async () => {
    await symlink(path.join(root, "문서", "회의록.txt"), path.join(root, "링크.txt")).catch(
      () => undefined,
    );
    const docs = await filesConnector(root).load([
      "/없음.txt",
      "/.desk/trash/secret.txt",
      "/../../etc/passwd",
      "/링크.txt",
    ]);
    expect(docs).toEqual([]);
  });
});

describe("감시자 배치 → 검색 알림", () => {
  it("변경은 file로, .md는 note로도, 지운 폴더는 접두사로 지운다", async () => {
    await notifySearch(ctx, {
      dirs: ["/문서"],
      paths: [
        { path: "/문서/a.txt", event: "add" },
        { path: "/문서/b.md", event: "change" },
        { path: "/옛폴더", event: "unlinkDir" },
      ],
    });
    expect(ctx.searchCalls).toEqual([
      { op: "prefix", source: "file", ids: ["/옛폴더/"] },
      { op: "prefix", source: "note", ids: ["/옛폴더/"] },
      { op: "changed", source: "file", ids: ["/문서/a.txt", "/문서/b.md", "/옛폴더"] },
      { op: "changed", source: "note", ids: ["/문서/b.md"] },
    ]);
  });

  it("폴더가 통째로 들어오면 소스를 다시 훑는다", async () => {
    await notifySearch(ctx, { dirs: ["/"], paths: [{ path: "/새폴더", event: "addDir" }] });
    expect(ctx.searchCalls.map((c) => `${c.op}:${c.source}`)).toEqual([
      "resync:file",
      "resync:note",
      "changed:file",
    ]);
  });
});
