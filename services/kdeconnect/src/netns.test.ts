import { describe, expect, it, vi } from "vitest";
import { hasExternalInterface, watchNetns } from "./netns.ts";

describe("hasExternalInterface", () => {
  it("lo만 있으면 고립된 네임스페이스다", () => {
    expect(hasExternalInterface(() => ({ lo: [] }))).toBe(false);
    expect(hasExternalInterface(() => ({}))).toBe(false);
  });
  it("eth0이나 tailscale0이 있으면 정상이다", () => {
    expect(hasExternalInterface(() => ({ lo: [], eth0: [] }))).toBe(true);
    expect(hasExternalInterface(() => ({ lo: [], tailscale0: [] }))).toBe(true);
  });
});

describe("watchNetns", () => {
  it("연속으로 정해진 횟수만큼 lo만 보일 때 한 번만 알린다", () => {
    const onOrphaned = vi.fn<() => void>();
    const seq = [false, false, true, false, false, false, false];
    const w = watchNetns({
      onOrphaned,
      misses: 3,
      intervalMs: 60_000,
      check: () => seq.shift() ?? false,
    });
    for (let i = 0; i < 5; i++) w.tick();
    expect(onOrphaned).not.toHaveBeenCalled();
    w.tick();
    expect(onOrphaned).toHaveBeenCalledTimes(1);
    w.tick();
    expect(onOrphaned).toHaveBeenCalledTimes(1);
    w.stop();
  });
  it("인터페이스가 계속 있으면 알리지 않는다", () => {
    const onOrphaned = vi.fn<() => void>();
    const w = watchNetns({ onOrphaned, intervalMs: 60_000, check: () => true });
    for (let i = 0; i < 10; i++) w.tick();
    expect(onOrphaned).not.toHaveBeenCalled();
    w.stop();
  });
});
