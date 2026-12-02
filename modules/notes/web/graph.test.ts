import { describe, expect, it } from "vitest";
import type { NoteIndex } from "../shared/types.ts";
import { buildGraph, buildTree, stripRelative, tagCounts } from "./graph.ts";

const index: NoteIndex = {
  vault: "/Notes",
  attachmentsFolder: "attachments",
  partial: false,
  folders: ["work", "empty"],
  files: ["Inbox.md", "work/회의록.md", "work/계획.md", "attachments/a.png"],
  notes: [
    {
      path: "Inbox.md",
      title: "받은 메모",
      mtime: 1,
      size: 1,
      tags: ["할일"],
      links: ["회의록", "없는 노트", "a.png"],
    },
    {
      path: "work/회의록.md",
      title: "회의록",
      mtime: 1,
      size: 1,
      tags: ["할일", "업무"],
      links: ["Inbox", "계획"],
    },
    { path: "work/계획.md", title: "계획", mtime: 1, size: 1, tags: [], links: ["../Inbox.md"] },
  ],
};

describe("buildGraph (T2.31, T2.33)", () => {
  it("백링크/나가는 링크/해석 안 된 링크", () => {
    const g = buildGraph(index);
    expect([...(g.incoming.get("Inbox.md") ?? [])].toSorted()).toEqual([
      "work/계획.md",
      "work/회의록.md",
    ]);
    expect([...(g.outgoing.get("Inbox.md") ?? [])]).toEqual(["work/회의록.md"]);
    expect([...(g.unresolved.get("Inbox.md") ?? [])]).toEqual(["없는 노트"]);
    expect([...(g.incoming.get("work/계획.md") ?? [])]).toEqual(["work/회의록.md"]);
  });

  it("상대 링크 해석", () => {
    expect(stripRelative("../Inbox.md", "work/계획.md")).toBe("Inbox.md");
    expect(stripRelative("./b.md", "work/a.md")).toBe("work/b.md");
    expect(stripRelative("plain", "work/a.md")).toBe("plain");
  });
});

describe("tagCounts / buildTree (T2.25, T2.32)", () => {
  it("태그 수", () => {
    expect(tagCounts(index)).toEqual([
      { tag: "할일", count: 2 },
      { tag: "업무", count: 1 },
    ]);
  });

  it("폴더 트리, 태그/검색 필터", () => {
    const t = buildTree(index, null, "");
    expect(t.notes.map((n) => n.name)).toEqual(["Inbox"]);
    expect(t.folders.map((f) => f.name)).toEqual(["empty", "work"]);
    expect(t.folders[1]?.notes.map((n) => n.name)).toEqual(["계획", "회의록"]);
    const tagged = buildTree(index, "업무", "");
    expect(tagged.folders.map((f) => f.name)).toEqual(["work"]);
    expect(buildTree(index, null, "받은").notes.map((n) => n.name)).toEqual(["Inbox"]);
  });
});
