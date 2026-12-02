import { describe, expect, it } from "vitest";
import type { FileEntry } from "../shared/types.ts";
import { boxSelect, clickSelect, emptySelection, moveSelection, sortEntries } from "./selection.ts";

const order = ["/a", "/b", "/c", "/d", "/e"];
const set = (s: { selected: ReadonlySet<string> }) => [...s.selected].toSorted();

describe("clickSelect", () => {
  it("클릭은 하나만, Ctrl은 토글, Shift는 범위", () => {
    let s = clickSelect(emptySelection, order, "/b", { shift: false, toggle: false });
    expect(set(s)).toEqual(["/b"]);
    s = clickSelect(s, order, "/d", { shift: true, toggle: false });
    expect(set(s)).toEqual(["/b", "/c", "/d"]);
    s = clickSelect(s, order, "/a", { shift: true, toggle: false });
    expect(set(s)).toEqual(["/a", "/b"]);
    s = clickSelect(s, order, "/e", { shift: false, toggle: true });
    expect(set(s)).toEqual(["/a", "/b", "/e"]);
    s = clickSelect(s, order, "/a", { shift: false, toggle: true });
    expect(set(s)).toEqual(["/b", "/e"]);
  });
});

describe("moveSelection", () => {
  it("화살표 이동과 Shift 확장", () => {
    let s = moveSelection(emptySelection, order, 1, false);
    expect(set(s)).toEqual(["/a"]);
    s = moveSelection(s, order, 1, false);
    expect(set(s)).toEqual(["/b"]);
    s = moveSelection(s, order, 2, true);
    expect(set(s)).toEqual(["/b", "/c", "/d"]);
    s = moveSelection({ selected: new Set(["/e"]), anchor: "/e" }, order, 5, false);
    expect(set(s)).toEqual(["/e"]);
  });
});

describe("boxSelect", () => {
  it("박스와 겹치는 항목만 (기존 선택에 더하기)", () => {
    const items = order.map((path, i) => ({
      path,
      rect: { left: 0, right: 100, top: i * 20, bottom: i * 20 + 20 },
    }));
    const s = boxSelect(items, { left: 10, right: 50, top: 25, bottom: 65 }, new Set(["/e"]));
    expect(set(s)).toEqual(["/b", "/c", "/d", "/e"]);
  });
});

function e(name: string, type: FileEntry["type"], size: number, mtime: number): FileEntry {
  return {
    name,
    path: `/${name}`,
    type,
    size,
    mtime,
    ext: name.includes(".") ? (name.split(".").pop() ?? "") : "",
    mime: "",
    hidden: false,
  };
}

describe("sortEntries", () => {
  const list = [
    e("b.txt", "file", 10, 3),
    e("폴더", "dir", 0, 1),
    e("a10.txt", "file", 30, 2),
    e("a2.txt", "file", 20, 1),
  ];
  it("폴더 먼저, 숫자는 자연 정렬", () => {
    expect(sortEntries(list, "name", "asc").map((x) => x.name)).toEqual([
      "폴더",
      "a2.txt",
      "a10.txt",
      "b.txt",
    ]);
    expect(sortEntries(list, "size", "desc").map((x) => x.name)).toEqual([
      "폴더",
      "a10.txt",
      "a2.txt",
      "b.txt",
    ]);
    expect(sortEntries(list, "mtime", "asc").map((x) => x.name)).toEqual([
      "폴더",
      "a2.txt",
      "a10.txt",
      "b.txt",
    ]);
  });
});
