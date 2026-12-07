import { describe, expect, it } from "vitest";
import { nextOccurrence, parseRrule, RecurrenceError } from "./recurrence.ts";

// T10.4: 반복 다음 회차 (마감일 기준 / 완료일 기준, COUNT/UNTIL)

describe("nextOccurrence", () => {
  it("마감일 기준: 지금 마감 다음 회차 (늦게 완료해도 다음 칸)", () => {
    const r = nextOccurrence({
      rrule: "FREQ=DAILY",
      repeatFrom: "due",
      seriesStart: "2026-12-01",
      current: { date: "2026-12-03", time: null },
      completedOn: "2026-12-06",
    });
    expect(r?.due).toEqual({ date: "2026-12-04", time: null });
    expect(r?.seriesStart).toBe("2026-12-01");
  });

  it("마감일 기준 매주 월요일 + 시각", () => {
    const r = nextOccurrence({
      rrule: "FREQ=WEEKLY;BYDAY=MO",
      repeatFrom: "due",
      seriesStart: "2026-12-07T09:30",
      current: { date: "2026-12-07", time: "09:30" },
      completedOn: "2026-12-07",
    });
    expect(r?.due).toEqual({ date: "2026-12-14", time: "09:30" });
  });

  it("마감일 기준 COUNT: 첫 회차부터 세어 끝나면 null", () => {
    const base = {
      rrule: "FREQ=DAILY;COUNT=3",
      repeatFrom: "due" as const,
      seriesStart: "2026-12-01",
    };
    expect(
      nextOccurrence({
        ...base,
        current: { date: "2026-12-02", time: null },
        completedOn: "2026-12-02",
      })?.due.date,
    ).toBe("2026-12-03");
    expect(
      nextOccurrence({
        ...base,
        current: { date: "2026-12-03", time: null },
        completedOn: "2026-12-03",
      }),
    ).toBeNull();
  });

  it("마감일 기준 UNTIL", () => {
    const r = nextOccurrence({
      rrule: "FREQ=WEEKLY;UNTIL=20261210",
      repeatFrom: "due",
      seriesStart: "2026-12-01",
      current: { date: "2026-12-08", time: null },
      completedOn: "2026-12-08",
    });
    expect(r).toBeNull();
  });

  it("월말: 매월 31일은 31일이 없는 달을 건너뛴다 (RFC 5545)", () => {
    const r = nextOccurrence({
      rrule: "FREQ=MONTHLY;BYMONTHDAY=31",
      repeatFrom: "due",
      seriesStart: "2026-01-31",
      current: { date: "2026-01-31", time: null },
      completedOn: "2026-01-31",
    });
    expect(r?.due.date).toBe("2026-03-31");
  });

  it("완료일 기준: 완료한 날 다음 회차, 시각은 유지", () => {
    const r = nextOccurrence({
      rrule: "FREQ=DAILY;INTERVAL=3",
      repeatFrom: "completed",
      seriesStart: "2026-12-01T08:00",
      current: { date: "2026-12-01", time: "08:00" },
      completedOn: "2026-12-05",
    });
    expect(r?.due).toEqual({ date: "2026-12-08", time: "08:00" });
  });

  it("완료일 기준 COUNT는 회차마다 1씩 줄고 1이면 끝", () => {
    const first = nextOccurrence({
      rrule: "FREQ=WEEKLY;COUNT=2",
      repeatFrom: "completed",
      seriesStart: null,
      current: { date: "2026-12-01", time: null },
      completedOn: "2026-12-02",
    });
    expect(first?.due.date).toBe("2026-12-09");
    expect(first?.rrule).toContain("COUNT=1");
    expect(
      nextOccurrence({
        rrule: first?.rrule ?? "",
        repeatFrom: "completed",
        seriesStart: null,
        current: first?.due ?? { date: "", time: null },
        completedOn: "2026-12-09",
      }),
    ).toBeNull();
  });

  it("시각을 새로 붙이면 첫 회차를 지금 마감으로 다시 잡는다", () => {
    const r = nextOccurrence({
      rrule: "FREQ=DAILY",
      repeatFrom: "due",
      seriesStart: "2026-12-01",
      current: { date: "2026-12-05", time: "07:00" },
      completedOn: "2026-12-05",
    });
    expect(r?.due).toEqual({ date: "2026-12-06", time: "07:00" });
    expect(r?.seriesStart).toBe("2026-12-05T07:00");
  });
});

describe("parseRrule", () => {
  it("틀린 규칙과 지원하지 않는 주기를 거부한다", () => {
    expect(() => parseRrule("FREQ=HOURLY")).toThrow(RecurrenceError);
    expect(() => parseRrule("FREQ=DAILY;INTERVAL=0")).toThrow(RecurrenceError);
    expect(parseRrule("FREQ=WEEKLY;BYDAY=MO,WE").freq).toBe("WEEKLY");
  });
});
