import { describe, expect, it, vi } from "vitest";
import { createBackStack, type BackHistory } from "./back.ts";

// 뒤로 가기 단계와 브라우저 히스토리 (T13.4). history.back()은 실제 브라우저처럼 비동기로 popstate를 보낸다.

const noop = (): void => undefined;

function fakeHistory() {
  const entries: unknown[] = [{ __TSR_index: 0 }];
  let index = 0;
  const queue: Array<() => void> = [];
  let onPop: (state: unknown) => void = noop;
  const h: BackHistory & { entries: unknown[]; index: () => number } = {
    get state() {
      return entries[index];
    },
    pushState: (state) => {
      entries.splice(index + 1);
      entries.push(state);
      index++;
    },
    back: () => {
      queue.push(() => {
        if (index === 0) return;
        index--;
        onPop(entries[index]);
      });
    },
    entries,
    index: () => index,
  };
  return {
    h,
    setPop: (fn: (s: unknown) => void) => {
      onPop = fn;
    },
    /** 사용자가 뒤로 가기 */
    userBack: () => {
      if (index === 0) return;
      index--;
      onPop(entries[index]);
    },
    flush: () => {
      while (queue.length > 0) queue.shift()?.();
    },
  };
}

function setup() {
  const f = fakeHistory();
  const s = createBackStack(f.h);
  f.setPop((st) => s.onPop(st));
  s.enable(true);
  return { ...f, s };
}

describe("back stack", () => {
  it("closes the top step on user back and keeps router state", () => {
    const { h, s, userBack } = setup();
    const closeApp = vi.fn<() => void>();
    const closeDetail = vi.fn<() => void>();
    s.push(closeApp);
    s.push(closeDetail);
    expect(h.entries.at(-1)).toMatchObject({ __TSR_index: 0, deskBack: 2 });
    userBack();
    expect(closeDetail).toHaveBeenCalledTimes(1);
    expect(closeApp).not.toHaveBeenCalled();
    userBack();
    expect(closeApp).toHaveBeenCalledTimes(1);
    expect(s.depth()).toBe(0);
  });

  it("releasing the top step goes back once without calling its handler", () => {
    const { h, s, flush } = setup();
    const fn = vi.fn<() => void>();
    const release = s.push(fn);
    release();
    release();
    flush();
    expect(fn).not.toHaveBeenCalled();
    expect(h.index()).toBe(0);
  });

  it("a step pushed while our own back is pending survives (more sheet → open app)", () => {
    const { h, s, flush, userBack } = setup();
    const closeMore = s.push(vi.fn<() => void>());
    const goHome = vi.fn<() => void>();
    closeMore();
    s.push(goHome);
    flush();
    expect(goHome).not.toHaveBeenCalled();
    expect(h.index()).toBe(1);
    expect(h.entries[1]).toMatchObject({ deskBack: 2 });
    userBack();
    expect(goHome).toHaveBeenCalledTimes(1);
  });

  it("skips entries of steps that were closed in the middle", () => {
    const { h, s, flush, userBack } = setup();
    const lower = s.push(vi.fn<() => void>());
    const upper = vi.fn<() => void>();
    s.push(upper);
    lower();
    userBack();
    expect(upper).toHaveBeenCalledTimes(1);
    // 닫힌 아래 단계 자리에 도착하면 한 번 더 뒤로 간다
    flush();
    expect(h.index()).toBe(0);
  });

  it("does nothing when disabled (desktop shell)", () => {
    const f = fakeHistory();
    const s = createBackStack(f.h);
    s.push(vi.fn<() => void>())();
    expect(f.h.entries).toHaveLength(1);
  });
});
