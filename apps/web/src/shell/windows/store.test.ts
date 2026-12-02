import { beforeEach, describe, expect, it } from "vitest";
import { clampRect, cascadePosition, rectForZone, resizeRect, snapZoneAt } from "./geometry.ts";
import { useWindowStore, type AppWindowSpec } from "./store.ts";

const notepad: AppWindowSpec = {
  appId: "notepad",
  title: "메모장",
  defaultSize: { w: 400, h: 300 },
};
const clock: AppWindowSpec = {
  appId: "clock",
  title: "시계",
  defaultSize: { w: 300, h: 200 },
  singleton: true,
};
const s = () => useWindowStore.getState();

beforeEach(() => {
  s().reset();
  s().setViewport({ w: 1200, h: 800 });
});

describe("geometry", () => {
  it("스냅 구역", () => {
    const vp = { w: 1000, h: 700 };
    expect(snapZoneAt(500, 2, vp)).toBe("top");
    expect(snapZoneAt(3, 300, vp)).toBe("left");
    expect(snapZoneAt(998, 300, vp)).toBe("right");
    expect(snapZoneAt(500, 300, vp)).toBeNull();
    expect(rectForZone("left", vp)).toEqual({ x: 0, y: 0, w: 500, h: 700 });
    expect(rectForZone("right", vp)).toEqual({ x: 500, y: 0, w: 500, h: 700 });
    expect(rectForZone("top", vp)).toEqual({ x: 0, y: 0, w: 1000, h: 700 });
  });

  it("화면 밖으로 나간 창을 끌어오고 최소 크기를 지킨다", () => {
    const r = clampRect(
      { x: -2000, y: -50, w: 50, h: 30 },
      { w: 1000, h: 700 },
      { w: 200, h: 100 },
    );
    expect(r.w).toBe(200);
    expect(r.h).toBe(100);
    expect(r.y).toBe(0);
    expect(r.x + r.w).toBeGreaterThanOrEqual(80);
  });

  it("왼쪽/위쪽 리사이즈는 반대쪽 변을 고정한다", () => {
    const start = { x: 100, y: 100, w: 400, h: 300 };
    expect(resizeRect(start, "se", 50, 20, { w: 100, h: 100 })).toEqual({
      x: 100,
      y: 100,
      w: 450,
      h: 320,
    });
    expect(resizeRect(start, "nw", 50, 20, { w: 100, h: 100 })).toEqual({
      x: 150,
      y: 120,
      w: 350,
      h: 280,
    });
    expect(resizeRect(start, "w", 390, 0, { w: 100, h: 100 })).toEqual({
      x: 400,
      y: 100,
      w: 100,
      h: 300,
    });
  });

  it("cascade로 겹치지 않게 비켜 연다", () => {
    const a = cascadePosition({ w: 300, h: 200 }, { w: 1200, h: 800 }, 0);
    const b = cascadePosition({ w: 300, h: 200 }, { w: 1200, h: 800 }, 1);
    expect(b.x - a.x).toBe(32);
  });
});

describe("창 관리자 스토어", () => {
  it("창을 열면 포커스되고 z-index가 올라간다", () => {
    const a = s().open(notepad);
    const b = s().open(notepad);
    expect(s().windows).toHaveLength(2);
    expect(s().focusedId).toBe(b);
    s().focus(a);
    const wa = s().windows.find((w) => w.id === a);
    const wb = s().windows.find((w) => w.id === b);
    expect(wa?.z).toBeGreaterThan(wb?.z ?? 0);
  });

  it("singleton 앱은 하나만 열고 다시 열면 기존 창을 앞으로 가져온다", () => {
    const a = s().open(clock);
    s().open(notepad);
    s().minimize(a);
    const again = s().open(clock, { tab: "x" });
    expect(again).toBe(a);
    expect(s().windows.filter((w) => w.appId === "clock")).toHaveLength(1);
    expect(s().windows.find((w) => w.id === a)).toMatchObject({
      minimized: false,
      params: { tab: "x" },
    });
    expect(s().focusedId).toBe(a);
  });

  it("최소화하면 다음 창에 포커스, 작업표시줄 버튼은 최소화/복원을 토글", () => {
    const a = s().open(notepad);
    const b = s().open(notepad);
    s().minimize(b);
    expect(s().focusedId).toBe(a);
    s().toggleFromTaskbar(b);
    expect(s().focusedId).toBe(b);
    s().toggleFromTaskbar(b);
    expect(s().windows.find((w) => w.id === b)?.minimized).toBe(true);
  });

  it("최대화 ↔ 복원", () => {
    const a = s().open(notepad);
    const before = s().windows.find((w) => w.id === a);
    s().toggleMaximize(a);
    expect(s().windows.find((w) => w.id === a)).toMatchObject({
      maximized: true,
      x: 0,
      y: 0,
      w: 1200,
      h: 800,
    });
    s().toggleMaximize(a);
    expect(s().windows.find((w) => w.id === a)).toMatchObject({
      maximized: false,
      x: before?.x,
      w: before?.w,
    });
  });

  it("스냅 후 끌면 원래 크기로 돌아간다", () => {
    const a = s().open(notepad);
    s().snap(a, "left");
    expect(s().windows.find((w) => w.id === a)).toMatchObject({ x: 0, w: 600, h: 800 });
    s().moveTo(a, 300, 200);
    expect(s().windows.find((w) => w.id === a)).toMatchObject({ x: 300, y: 200, w: 400, h: 300 });
  });

  it("닫으면 사라지고 포커스가 남은 창으로 간다", () => {
    const a = s().open(notepad);
    const b = s().open(notepad);
    s().close(b);
    expect(s().windows.map((w) => w.id)).toEqual([a]);
    expect(s().focusedId).toBe(a);
  });

  it("레이아웃을 저장하고 복원한다 (모르는 앱/중복 singleton은 건너뜀)", () => {
    const a = s().open(notepad);
    s().moveTo(a, 50, 60);
    const c = s().open(clock);
    s().toggleMaximize(c);
    const saved = s().serialize();
    expect(saved).toEqual([
      expect.objectContaining({ appId: "notepad", x: 50, y: 60, maximized: false }),
      expect.objectContaining({ appId: "clock", maximized: true, w: 300, h: 200 }),
    ]);
    s().reset();
    s().hydrate(
      [
        ...saved,
        {
          appId: "ghost",
          x: 0,
          y: 0,
          w: 300,
          h: 300,
          minimized: false,
          maximized: false,
          params: {},
        },
        saved[1] ?? saved[0]!,
      ],
      new Map([
        ["notepad", notepad],
        ["clock", clock],
      ]),
    );
    expect(s().windows.map((w) => w.appId)).toEqual(["notepad", "clock"]);
    expect(s().windows[1]).toMatchObject({ maximized: true, w: 1200 });
    expect(s().focusedId).toBe(s().windows[1]?.id);
  });

  it("뷰포트가 줄면 창을 화면 안으로 다시 맞춘다", () => {
    const a = s().open(notepad);
    s().moveTo(a, 1100, 700);
    s().setViewport({ w: 600, h: 400 });
    const w = s().windows.find((x) => x.id === a);
    expect((w?.x ?? 0) <= 600 - 80).toBe(true);
    expect((w?.y ?? 0) <= 400 - 32).toBe(true);
  });
});
