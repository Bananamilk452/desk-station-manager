import { describe, expect, it } from "vitest";
import { expand } from "./expand.ts";
import { buildIcs, escapeText, isValidRrule, parseIcs, updateIcs } from "./ical.ts";
import type { CalEvent } from "./model.ts";
import { isoUtc, parseWall, rfc3339ToWall, utcToWall, wallToUtc } from "./time.ts";

// T3.15: 반복/예외/시간대 처리 테스트

const ics = (body: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n${body
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .join("\r\n")}\r\nEND:VCALENDAR\r\n`;

const toEvent = (p: ReturnType<typeof parseIcs>[number]): CalEvent => ({
  ...p,
  remoteId: p.uid,
  etag: null,
  raw: null,
});

const ms = (iso: string) => Date.parse(iso);

describe("time", () => {
  it("서울(고정 오프셋) 벽시계 ↔ UTC", () => {
    expect(isoUtc(wallToUtc(parseWall("2026-12-03T10:00:00"), "Asia/Seoul"))).toBe(
      "2026-12-03T01:00:00Z",
    );
    expect(utcToWall(ms("2026-12-03T01:00:00Z"), "Asia/Seoul")).toMatchObject({ h: 10, d: 3 });
  });

  it("뉴욕 일광절약시간: 여름/겨울 오프셋", () => {
    expect(isoUtc(wallToUtc(parseWall("2026-07-01T10:00:00"), "America/New_York"))).toBe(
      "2026-07-01T14:00:00Z",
    );
    expect(isoUtc(wallToUtc(parseWall("2026-12-01T10:00:00"), "America/New_York"))).toBe(
      "2026-12-01T15:00:00Z",
    );
  });

  it("없는 시각(봄 전환 02:30)은 뒤로 밀리고, 두 번 있는 시각(가을 01:30)은 이른 쪽", () => {
    // 2026-03-08 02:00 → 03:00 (EST → EDT)
    expect(isoUtc(wallToUtc(parseWall("2026-03-08T02:30:00"), "America/New_York"))).toBe(
      "2026-03-08T07:30:00Z",
    );
    // 2026-11-01 02:00 → 01:00 (EDT → EST): 01:30 EDT = 05:30Z
    expect(isoUtc(wallToUtc(parseWall("2026-11-01T01:30:00"), "America/New_York"))).toBe(
      "2026-11-01T05:30:00Z",
    );
  });

  it("RFC 3339 → 다른 시간대 벽시계", () => {
    expect(rfc3339ToWall("2026-12-03T10:00:00+09:00", "UTC")).toBe("2026-12-03T01:00:00");
    expect(rfc3339ToWall("2026-12-03T01:00:00Z", "Asia/Seoul")).toBe("2026-12-03T10:00:00");
    // 오프셋 없는 값은 서버 지역 시간과 무관하게 그대로 벽시계
    expect(rfc3339ToWall("2026-12-03T10:00:00", "Asia/Seoul")).toBe("2026-12-03T10:00:00");
  });
});

describe("parseIcs", () => {
  it("TZID, UTC, 종일, DURATION, 떠 있는 시각", () => {
    const evs = parseIcs(
      ics(`
        BEGIN:VEVENT
        UID:a
        DTSTART;TZID=Asia/Seoul:20261203T100000
        DTEND;TZID=Asia/Seoul:20261203T113000
        SUMMARY:회의\\, 1차
        DESCRIPTION:줄1\\n줄2
        END:VEVENT
        BEGIN:VEVENT
        UID:b
        DTSTART:20261203T010000Z
        DURATION:PT45M
        SUMMARY:UTC
        END:VEVENT
        BEGIN:VEVENT
        UID:c
        DTSTART;VALUE=DATE:20261225
        SUMMARY:성탄절
        END:VEVENT
        BEGIN:VEVENT
        UID:d
        DTSTART:20261204T090000
        DTEND:20261204T100000
        SUMMARY:floating
        END:VEVENT
      `),
      "Asia/Seoul",
    );
    const by = Object.fromEntries(evs.map((e) => [e.uid, e]));
    expect(by["a"]).toMatchObject({
      start: "2026-12-03T10:00:00",
      end: "2026-12-03T11:30:00",
      tz: "Asia/Seoul",
      summary: "회의, 1차",
      description: "줄1\n줄2",
      allDay: false,
    });
    expect(by["b"]).toMatchObject({
      start: "2026-12-03T01:00:00",
      end: "2026-12-03T01:45:00",
      tz: "UTC",
    });
    expect(by["c"]).toMatchObject({ allDay: true, start: "2026-12-25", end: "2026-12-26", tz: "" });
    expect(by["d"]).toMatchObject({ tz: "Asia/Seoul", start: "2026-12-04T09:00:00" });
  });

  it("RRULE + EXDATE + RECURRENCE-ID(옮김/취소) + VALARM + ATTENDEE를 한 일정으로 합친다", () => {
    const [e] = parseIcs(
      ics(`
        BEGIN:VEVENT
        UID:weekly
        DTSTART;TZID=America/New_York:20261005T100000
        DTEND;TZID=America/New_York:20261005T110000
        RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=8
        EXDATE;TZID=America/New_York:20261012T100000
        SUMMARY:주간 회의
        ATTENDEE;CN=Kim:mailto:kim@example.com
        BEGIN:VALARM
        ACTION:DISPLAY
        TRIGGER:-PT15M
        END:VALARM
        BEGIN:VALARM
        ACTION:DISPLAY
        TRIGGER;RELATED=START:-P1D
        END:VALARM
        END:VEVENT
        BEGIN:VEVENT
        UID:weekly
        RECURRENCE-ID;TZID=America/New_York:20261019T100000
        DTSTART;TZID=America/New_York:20261020T140000
        DTEND;TZID=America/New_York:20261020T150000
        SUMMARY:주간 회의 (화요일로 옮김)
        END:VEVENT
        BEGIN:VEVENT
        UID:weekly
        RECURRENCE-ID:20261026T140000Z
        DTSTART:20261026T140000Z
        DTEND:20261026T150000Z
        STATUS:CANCELLED
        SUMMARY:취소
        END:VEVENT
      `),
      "Asia/Seoul",
    );
    expect(e).toBeDefined();
    if (e === undefined) return;
    // ical.js가 규칙 순서를 정규화한다
    expect(e.rrule).toBe("FREQ=WEEKLY;COUNT=8;BYDAY=MO");
    expect(e.exdates).toEqual(["2026-10-12T10:00:00"]);
    expect(e.reminders).toEqual([15, 1440]);
    expect(e.attendees).toEqual([{ email: "kim@example.com", name: "Kim" }]);
    expect(e.overrides).toHaveLength(2);
    // UTC로 적힌 RECURRENCE-ID도 마스터 시간대 벽시계로 맞춘다
    expect(e.overrides.find((o) => o.cancelled)?.recurrenceId).toBe("2026-10-26T10:00:00");

    const inst = expand(
      toEvent(e),
      ms("2026-10-01T00:00:00Z"),
      ms("2026-12-31T00:00:00Z"),
      "Asia/Seoul",
    );
    const keys = inst.map((i) => `${i.recurrenceId}→${isoUtc(i.startMs)}`);
    expect(keys).toEqual([
      "2026-10-05T10:00:00→2026-10-05T14:00:00Z",
      // 10-12 EXDATE
      "2026-10-19T10:00:00→2026-10-20T18:00:00Z", // 화요일 14:00으로 옮김
      // 10-26 취소
      // 11-01 일광절약시간 종료 뒤에도 현지 10:00 유지 → UTC 15:00
      "2026-11-02T10:00:00→2026-11-02T15:00:00Z",
      "2026-11-09T10:00:00→2026-11-09T15:00:00Z",
      "2026-11-16T10:00:00→2026-11-16T15:00:00Z",
      "2026-11-23T10:00:00→2026-11-23T15:00:00Z",
    ]);
    expect(inst[1]?.summary).toBe("주간 회의 (화요일로 옮김)");
  });

  it("IANA가 아닌 TZID는 VTIMEZONE으로 UTC를 구해 기본 시간대로 옮긴다", () => {
    const [e] = parseIcs(
      ics(`
        BEGIN:VTIMEZONE
        TZID:Korea Standard Time
        BEGIN:STANDARD
        DTSTART:16010101T000000
        TZOFFSETFROM:+0900
        TZOFFSETTO:+0900
        END:STANDARD
        END:VTIMEZONE
        BEGIN:VEVENT
        UID:win
        DTSTART;TZID=Korea Standard Time:20261203T150000
        DTEND;TZID=Korea Standard Time:20261203T160000
        SUMMARY:Outlook
        END:VEVENT
      `),
      "Asia/Seoul",
    );
    expect(e).toMatchObject({
      tz: "Asia/Seoul",
      start: "2026-12-03T15:00:00",
      end: "2026-12-03T16:00:00",
    });
  });

  it("깨진 입력과 UID 없는 VEVENT는 건너뛴다", () => {
    expect(parseIcs("not ical", "UTC")).toEqual([]);
    expect(parseIcs(ics("BEGIN:VEVENT\nDTSTART:20260101T000000Z\nEND:VEVENT"), "UTC")).toEqual([]);
  });
});

describe("expand", () => {
  const base: CalEvent = {
    uid: "x",
    remoteId: "x",
    etag: null,
    summary: "s",
    description: "",
    location: "",
    allDay: false,
    start: "2026-01-30T09:00:00",
    end: "2026-01-30T09:30:00",
    tz: "Asia/Seoul",
    rrule: null,
    exdates: [],
    overrides: [],
    reminders: [],
    status: "confirmed",
    attendees: [],
    raw: null,
    updatedAt: "",
  };

  it("매월 마지막 금요일", () => {
    const inst = expand(
      { ...base, rrule: "FREQ=MONTHLY;BYDAY=-1FR" },
      ms("2026-01-01T00:00:00Z"),
      ms("2026-05-01T00:00:00Z"),
      "Asia/Seoul",
    );
    expect(inst.map((i) => i.recurrenceId?.slice(0, 10))).toEqual([
      "2026-01-30",
      "2026-02-27",
      "2026-03-27",
      "2026-04-24",
    ]);
  });

  it("종일 매년 반복은 보는 사람 시간대의 자정 기준", () => {
    const inst = expand(
      {
        ...base,
        allDay: true,
        start: "2020-05-05",
        end: "2020-05-06",
        tz: "",
        rrule: "FREQ=YEARLY",
      },
      ms("2026-01-01T00:00:00Z"),
      ms("2027-01-01T00:00:00Z"),
      "Asia/Seoul",
    );
    expect(inst).toHaveLength(1);
    expect(inst[0]).toMatchObject({ start: "2026-05-05", end: "2026-05-06" });
    expect(isoUtc(inst[0]?.startMs ?? 0)).toBe("2026-05-04T15:00:00Z");
  });

  it("UNTIL과 범위 밖에서 범위 안으로 옮긴 예외", () => {
    const inst = expand(
      {
        ...base,
        start: "2026-03-02T09:00:00",
        end: "2026-03-02T10:00:00",
        rrule: "FREQ=DAILY;UNTIL=20260304T000000Z",
        overrides: [
          {
            recurrenceId: "2026-03-02T09:00:00",
            cancelled: false,
            start: "2026-03-10T09:00:00",
            end: "2026-03-10T10:00:00",
          },
        ],
      },
      ms("2026-03-09T00:00:00Z"),
      ms("2026-03-11T00:00:00Z"),
      "Asia/Seoul",
    );
    expect(inst.map((i) => i.start)).toEqual(["2026-03-10T09:00:00"]);
  });

  it("단일 일정은 겹칠 때만, 취소된 일정은 안 나온다", () => {
    expect(
      expand(base, ms("2026-01-30T00:00:00Z"), ms("2026-01-31T00:00:00Z"), "UTC"),
    ).toHaveLength(1);
    expect(
      expand(base, ms("2026-02-01T00:00:00Z"), ms("2026-02-02T00:00:00Z"), "UTC"),
    ).toHaveLength(0);
    expect(
      expand({ ...base, status: "cancelled" }, 0, Number.MAX_SAFE_INTEGER, "UTC"),
    ).toHaveLength(0);
  });
});

describe("buildIcs / updateIcs", () => {
  const draft = {
    summary: "점심; 약속, 강남",
    description: "첫 줄\n둘째 줄",
    location: "",
    allDay: false,
    start: "2026-12-05T12:00:00",
    end: "2026-12-05T13:00:00",
    tz: "Asia/Seoul",
    rrule: "FREQ=WEEKLY;BYDAY=SA",
    reminders: [10],
    exdates: ["2026-12-12T12:00:00"],
    overrides: [],
  };

  it("만든 것을 다시 읽으면 같은 값", () => {
    const text = buildIcs("uid-1@desk", draft, new Date("2026-12-03T00:00:00Z"));
    expect(text).toContain("DTSTART;TZID=Asia/Seoul:20261205T120000");
    expect(text).toContain("SUMMARY:점심\\; 약속\\, 강남");
    const [e] = parseIcs(text, "UTC");
    expect(e).toMatchObject({
      uid: "uid-1@desk",
      summary: draft.summary,
      description: draft.description,
      start: draft.start,
      tz: "Asia/Seoul",
      rrule: draft.rrule,
      exdates: draft.exdates,
      reminders: [10],
    });
  });

  it("원본을 고칠 때 모르는 속성(ATTENDEE, X-*)은 보존하고 SEQUENCE를 올린다", () => {
    const raw = ics(`
      BEGIN:VEVENT
      UID:keep
      DTSTART:20261201T000000Z
      DTEND:20261201T010000Z
      SUMMARY:old
      SEQUENCE:3
      ATTENDEE;CN=Lee:mailto:lee@example.com
      X-CUSTOM-PROP:hello
      CATEGORIES:work
      END:VEVENT
    `);
    const out = updateIcs(raw, "keep", { ...draft, rrule: null, exdates: [] });
    expect(out).toContain("X-CUSTOM-PROP:hello");
    expect(out).toContain("CATEGORIES:work");
    expect(out).toContain("SEQUENCE:4");
    expect(out).not.toContain("SUMMARY:old");
    const [e] = parseIcs(out, "UTC");
    expect(e?.attendees).toEqual([{ email: "lee@example.com", name: "Lee" }]);
    expect(e?.start).toBe("2026-12-05T12:00:00");
  });

  it("예외 회차를 RECURRENCE-ID VEVENT로 쓴다", () => {
    const text = buildIcs("r", {
      ...draft,
      exdates: [],
      overrides: [
        {
          recurrenceId: "2026-12-19T12:00:00",
          cancelled: false,
          start: "2026-12-19T18:00:00",
          end: "2026-12-19T19:00:00",
          summary: "저녁으로",
        },
      ],
    });
    const [e] = parseIcs(text, "UTC");
    expect(e?.overrides).toEqual([
      expect.objectContaining({
        recurrenceId: "2026-12-19T12:00:00",
        start: "2026-12-19T18:00:00",
        summary: "저녁으로",
      }),
    ]);
  });

  it("텍스트 이스케이프와 RRULE 검증", () => {
    expect(escapeText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
    expect(isValidRrule("FREQ=WEEKLY;BYDAY=MO,WE")).toBe(true);
    expect(isValidRrule("garbage")).toBe(false);
  });
});
