import { describe, expect, it } from "vitest";
import { readMailInput, zonedDayEnd, zonedDayStart } from "./agent-tools.ts";

// read_mail 기간 조건 (T15.14)

describe("zonedDayStart / zonedDayEnd", () => {
  it("소유자 시간대의 0시와 다음 날 0시", () => {
    expect(zonedDayStart("2026-12-18", "Asia/Seoul")?.toISOString()).toBe(
      "2026-12-17T15:00:00.000Z",
    );
    expect(zonedDayEnd("2026-12-18", "Asia/Seoul")?.toISOString()).toBe("2026-12-18T15:00:00.000Z");
    expect(zonedDayStart("2026-12-18", "UTC")?.toISOString()).toBe("2026-12-18T00:00:00.000Z");
  });

  it("서머타임이 바뀌는 날도 그날 0시~다음 날 0시다 (뉴욕 2026-03-08은 23시간)", () => {
    const s = zonedDayStart("2026-03-08", "America/New_York");
    const e = zonedDayEnd("2026-03-08", "America/New_York");
    expect(s?.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(e?.toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });

  it("월말을 넘긴다", () => {
    expect(zonedDayEnd("2026-12-31", "Asia/Seoul")?.toISOString()).toBe("2026-12-31T15:00:00.000Z");
  });

  it("형식이 틀리면 null, 입력 스키마도 거부한다", () => {
    expect(zonedDayStart("12/18", "Asia/Seoul")).toBeNull();
    expect(readMailInput.safeParse({ since: "2026-12" }).success).toBe(false);
    expect(readMailInput.parse({})).toMatchObject({ folder: "inbox", limit: 10, unread: false });
  });
});
