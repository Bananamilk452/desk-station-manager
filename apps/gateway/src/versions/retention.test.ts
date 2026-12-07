import { describe, expect, it } from "vitest";
import { planPrune, type PruneRow, type RetentionPolicy } from "./retention.ts";

// T11.11: 보존 정책 (시간/일/주 솎아내기, 전체 용량 상한)

const H = 3_600_000;
const D = 24 * H;
const now = new Date("2026-12-07T12:00:00Z");
const policy: RetentionPolicy = {
  keepAllHours: 24,
  hourlyDays: 7,
  dailyDays: 30,
  weeklyDays: 365,
  maxBytes: 0,
};

let seq = 0;
function row(path: string, ageMs: number, opts: Partial<PruneRow> = {}): PruneRow {
  seq++;
  return {
    id: `v${seq}`,
    path,
    createdAt: new Date(now.getTime() - ageMs),
    deletedAt: null,
    blobHash: `h${seq}`,
    storedSize: 100,
    ...opts,
  };
}

describe("planPrune", () => {
  it("keeps everything from the last 24 hours", () => {
    const rows = [row("/a", 1000), row("/a", 2 * H), row("/a", 23 * H)];
    expect(planPrune(rows, now, policy).size).toBe(0);
  });

  it("keeps the newest version per hour for 7 days, per day for 30, per week for a year", () => {
    const base = 3 * D;
    const hourly = [row("/a", base + 10 * 60_000), row("/a", base + 20 * 60_000)];
    const dailyA = row("/a", 10 * D + 2 * H);
    const dailyB = row("/a", 10 * D + 5 * H);
    const old = row("/a", 400 * D);
    const removed = planPrune([row("/a", 1000), ...hourly, dailyA, dailyB, old], now, policy);
    // 같은 시간 구간에서는 새 것(10분 전)만 남는다
    expect(removed.has(hourly[0]?.id ?? "")).toBe(false);
    expect(removed.has(hourly[1]?.id ?? "")).toBe(true);
    expect(removed.has(dailyA.id)).toBe(false);
    expect(removed.has(dailyB.id)).toBe(true);
    expect(removed.has(old.id)).toBe(true);
  });

  it("never drops the latest version of a live file by age, but does for deleted files", () => {
    const live = row("/live", 500 * D);
    const gone = row("/gone", 500 * D, { deletedAt: new Date(now.getTime() - 400 * D) });
    const removed = planPrune([live, gone], now, policy);
    expect(removed.has(live.id)).toBe(false);
    expect(removed.has(gone.id)).toBe(true);
  });

  it("enforces the total size cap oldest first, counting shared blobs once", () => {
    const a = row("/a", 5 * H, { blobHash: "shared", storedSize: 600 });
    const b = row("/b", 4 * H, { blobHash: "shared", storedSize: 600 });
    const c = row("/c", 3 * H, { storedSize: 300 });
    const d = row("/d", 2 * H, { storedSize: 300 });
    // 합계 600(shared 1번) + 300 + 300 = 1200 → 700 이하로
    const removed = planPrune([a, b, c, d], now, { ...policy, maxBytes: 700 });
    expect([...removed].toSorted()).toEqual([a.id, b.id].toSorted());
  });
});
