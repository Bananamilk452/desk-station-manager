import { describe, expect, it } from "vitest";
import { addDaysTo, dueAtOf, remindAtOf, todayIn } from "./service.ts";

// T10.4/T10.10: 시간대와 일광절약시간(DST). 마감은 벽시계 + 시간대로 저장하고 UTC는 계산한다

const settings = { remindersEnabled: true, defaultReminder: 0, dateOnlyTime: "09:00" };

describe("dueAtOf", () => {
  it("Asia/Seoul 벽시계 → UTC", () => {
    expect(dueAtOf("2026-12-08", "15:00", "Asia/Seoul")?.toISOString()).toBe(
      "2026-12-08T06:00:00.000Z",
    );
  });

  it("DST 전후로 같은 벽시계 시각이 유지된다 (America/New_York)", () => {
    // 2026-03-08 02:00에 EST(-5) → EDT(-4)
    expect(dueAtOf("2026-03-07", "09:00", "America/New_York")?.toISOString()).toBe(
      "2026-03-07T14:00:00.000Z",
    );
    expect(dueAtOf("2026-03-09", "09:00", "America/New_York")?.toISOString()).toBe(
      "2026-03-09T13:00:00.000Z",
    );
  });

  it("DST로 없는 시각은 뒤로 민다 (02:30 → 03:30)", () => {
    expect(dueAtOf("2026-03-08", "02:30", "America/New_York")?.toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
  });

  it("날짜만 있으면 null", () => {
    expect(dueAtOf("2026-12-08", null, "Asia/Seoul")).toBeNull();
  });
});

describe("remindAtOf", () => {
  const now = Date.parse("2026-12-07T00:00:00Z");
  const base = {
    status: "todo",
    dueDate: "2026-12-08",
    dueTime: "15:00",
    tz: "Asia/Seoul",
    reminder: null,
  };

  it("시각 마감: 기본 미리 알림(0분) = 마감 시각, 할 일별 분 단위", () => {
    expect(remindAtOf(base, settings, "Asia/Seoul", now)?.toISOString()).toBe(
      "2026-12-08T06:00:00.000Z",
    );
    expect(remindAtOf({ ...base, reminder: 30 }, settings, "Asia/Seoul", now)?.toISOString()).toBe(
      "2026-12-08T05:30:00.000Z",
    );
  });

  it("날짜만 있는 마감은 설정 시각(소유자 시간대)", () => {
    expect(
      remindAtOf({ ...base, dueTime: null, tz: null }, settings, "Asia/Seoul", now)?.toISOString(),
    ).toBe("2026-12-08T00:00:00.000Z");
  });

  it("끈 알림, 완료, 지난 시각, 전체 꺼짐은 null", () => {
    expect(remindAtOf({ ...base, reminder: -1 }, settings, "Asia/Seoul", now)).toBeNull();
    expect(remindAtOf({ ...base, status: "done" }, settings, "Asia/Seoul", now)).toBeNull();
    expect(remindAtOf({ ...base, dueDate: "2026-12-01" }, settings, "Asia/Seoul", now)).toBeNull();
    expect(
      remindAtOf(base, { ...settings, remindersEnabled: false }, "Asia/Seoul", now),
    ).toBeNull();
  });
});

describe("날짜 도우미", () => {
  it("todayIn은 시간대 기준, addDaysTo는 월/윤년을 넘는다", () => {
    const t = Date.parse("2026-12-07T16:00:00Z");
    expect(todayIn("Asia/Seoul", t)).toBe("2026-12-08");
    expect(todayIn("UTC", t)).toBe("2026-12-07");
    expect(addDaysTo("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysTo("2026-12-31", 1)).toBe("2027-01-01");
  });
});
