import { describe, expect, it } from "vitest";
import { moveInList, readingOrder } from "../dashboard/layout.ts";
import { fitTarget, initialTarget, rankTargets } from "../../share/targets.ts";
import { autoShellKind, resolveShellKind, NARROW_QUERY, TOUCH_ONLY_QUERY } from "../shell-kind.ts";
import { appsToUnmount, maxMountedApps, togglePinned } from "./rules.ts";

// 모바일 셸의 순수 규칙 (T13.2, T13.3, T13.6, T13.10)

const media = (on: string[]) => (q: string) => on.includes(q);
const payload = (
  files: Array<{ name: string; type: string; size: number }>,
  text: string | null = null,
) => ({
  title: null,
  text,
  url: null,
  files,
});

describe("shell selection", () => {
  it("auto picks mobile for narrow screens or touch-only devices", () => {
    expect(autoShellKind(media([]))).toBe("desktop");
    expect(autoShellKind(media([NARROW_QUERY]))).toBe("mobile");
    expect(autoShellKind(media([TOUCH_ONLY_QUERY]))).toBe("mobile");
  });
  it("a forced mode wins", () => {
    expect(resolveShellKind("desktop", media([NARROW_QUERY]))).toBe("desktop");
    expect(resolveShellKind("mobile", media([]))).toBe("mobile");
  });
});

describe("recent apps", () => {
  it("unmounts the least recently used apps beyond the device limit, never the current one", () => {
    const wins = [
      { id: "a", z: 1 },
      { id: "b", z: 5 },
      { id: "c", z: 3 },
      { id: "d", z: 4 },
    ];
    expect(appsToUnmount(wins, "b", 4)).toEqual([]);
    expect(appsToUnmount(wins, "b", 2)).toEqual(["a", "c"]);
    expect(appsToUnmount(wins, "a", 3)).toEqual(["c"]);
    expect(maxMountedApps(2)).toBe(2);
    expect(maxMountedApps(8)).toBe(5);
    expect(maxMountedApps(undefined)).toBe(4);
  });
  it("pins up to four apps in tap order", () => {
    expect(togglePinned(["home", "mail"], "notes")).toEqual(["home", "mail", "notes"]);
    expect(togglePinned(["home", "mail", "tasks", "notes"], "calendar")).toHaveLength(4);
    expect(togglePinned(["home", "mail"], "mail")).toEqual(["home"]);
  });
});

describe("list dashboard", () => {
  it("moves a widget up/down and restacks full width in reading order", () => {
    const items = [
      { i: "b", widget: "b", x: 6, y: 0, w: 6, h: 2 },
      { i: "a", widget: "a", x: 0, y: 0, w: 6, h: 3 },
      { i: "c", widget: "c", x: 0, y: 3, w: 12, h: 1 },
    ];
    expect(readingOrder(items).map((x) => x.i)).toEqual(["a", "b", "c"]);
    const moved = moveInList(items, "c", -1);
    expect(moved.map((x) => [x.i, x.y, x.w])).toEqual([
      ["a", 0, 12],
      ["c", 3, 12],
      ["b", 4, 12],
    ]);
    expect(moveInList(items, "a", -1).map((x) => x.i)).toEqual(["a", "b", "c"]);
  });
});

describe("share target fit", () => {
  const notes = {
    id: "notes.note",
    moduleId: "notes",
    name: "메모",
    icon: "📝",
    accepts: { text: true, url: true, files: { accept: ["image/*"], maxBytes: 10, maxCount: 1 } },
  };
  const tasks = {
    id: "tasks.task",
    moduleId: "tasks",
    name: "할 일",
    icon: "✅",
    accepts: { text: true, url: true },
  };

  it("explains what is dropped and blocks over-limit files", () => {
    expect(
      fitTarget(tasks, payload([{ name: "a.png", type: "image/png", size: 1 }])),
    ).toMatchObject({
      usable: false,
      dropped: ["파일 1개"],
    });
    expect(
      fitTarget(notes, payload([{ name: "a.png", type: "image/png", size: 99 }])).problem,
    ).toMatch(/너무 큽니다/);
  });

  it("puts usable targets first and remembers the last choice when it still fits", () => {
    const fits = rankTargets(
      [tasks, notes],
      payload([{ name: "a.png", type: "image/png", size: 1 }]),
    );
    expect(fits.map((f) => f.target.id)).toEqual(["notes.note", "tasks.task"]);
    expect(initialTarget(fits, "tasks.task")).toBe("notes.note");
    const text = rankTargets([notes, tasks], payload([], "글"));
    expect(initialTarget(text, "tasks.task")).toBe("tasks.task");
  });
});
