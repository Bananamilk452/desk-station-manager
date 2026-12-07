import { scheduleConfigSchema } from "@desk/shared";
import { describe, expect, it } from "vitest";
import { isValidTimeZone, nextRuns, ScheduleError, toCron } from "./schedule.ts";

// 스케줄 트리거 (T12.4, R23): 간단 편집기 → cron, 시간대/DST

const cfg = (v: Record<string, unknown>) => scheduleConfigSchema.parse(v);

describe("toCron", () => {
  it("매일/평일/매주", () => {
    expect(toCron(cfg({ frequency: "daily", time: "08:00" }))).toBe("0 8 * * *");
    expect(toCron(cfg({ frequency: "weekdays", time: "07:30" }))).toBe("30 7 * * 1-5");
    expect(toCron(cfg({ frequency: "weekly", time: "18:05", weekdays: [5, 1, 5] }))).toBe(
      "5 18 * * 1,5",
    );
    expect(() => toCron(cfg({ frequency: "weekly", weekdays: [] }))).toThrow(ScheduleError);
  });
  it("cron 식은 다섯 칸만", () => {
    expect(toCron(cfg({ mode: "cron", cron: " 0  9 * * MON " }))).toBe("0 9 * * MON");
    expect(() => toCron(cfg({ mode: "cron", cron: "0 0 9 * * *" }))).toThrow(/다섯/);
    expect(() => toCron(cfg({ mode: "cron", cron: "0 9 * * *; rm" }))).toThrow(ScheduleError);
  });
});

describe("nextRuns", () => {
  it("시간대 기준으로 다음 실행 시각을 낸다", () => {
    const from = new Date("2026-12-07T00:00:00Z");
    const [first] = nextRuns("0 8 * * *", "Asia/Seoul", from, 1);
    expect(first?.toISOString()).toBe("2026-12-07T23:00:00.000Z");
  });
  it("DST 전환을 따른다 (America/New_York)", () => {
    const from = new Date("2026-03-07T00:00:00Z");
    const runs = nextRuns("0 8 * * *", "America/New_York", from, 2).map((d) => d.toISOString());
    // 3월 8일 DST 시작: 08:00 EST(13:00Z) → 08:00 EDT(12:00Z)
    expect(runs).toEqual(["2026-03-07T13:00:00.000Z", "2026-03-08T12:00:00.000Z"]);
  });
  it("잘못된 식/시간대는 ScheduleError", () => {
    expect(() => nextRuns("61 8 * * *", "UTC", new Date())).toThrow(ScheduleError);
    expect(() => nextRuns("0 8 * * *", "Mars/Base", new Date())).toThrow(/시간대/);
    expect(isValidTimeZone("Asia/Seoul")).toBe(true);
    expect(isValidTimeZone("")).toBe(false);
  });
});
