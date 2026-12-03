import { describe, expect, it } from "vitest";
import { parseKoreanEvent, parseNaturalEvent } from "./nl-event.ts";

// 자연어 일정 (T5.19, R11). 기준 시각: 2026-12-03(목) 10:00 로컬

const NOW = new Date(2026, 11, 3, 10, 0);
const p = (s: string) => parseNaturalEvent(s, NOW);

describe("한국어 자연어 일정", () => {
  it.each([
    ["내일 오후 3시 치과", "치과", "2026-12-04T15:00", "2026-12-04T16:00"],
    ["내일 오후 3시에 치과", "치과", "2026-12-04T15:00", "2026-12-04T16:00"],
    ["모레 10시 회의", "회의", "2026-12-05T10:00", "2026-12-05T11:00"],
    ["글피 오전 9시 반 보고", "보고", "2026-12-06T09:30", "2026-12-06T10:30"],
    ["오늘 저녁 7시 반 저녁 약속", "저녁 약속", "2026-12-03T19:30", "2026-12-03T20:30"],
    ["다음주 화요일 14:00 팀 미팅", "팀 미팅", "2026-12-08T14:00", "2026-12-08T15:00"],
    ["다음 주 월요일 오전 11시 주간회의", "주간회의", "2026-12-07T11:00", "2026-12-07T12:00"],
    ["이번주 금요일 오후 2시 30분 면접", "면접", "2026-12-04T14:30", "2026-12-04T15:30"],
    ["금요일 세시 면접", "면접", "2026-12-04T15:00", "2026-12-04T16:00"],
    ["3일 후 오전 9시 보고", "보고", "2026-12-06T09:00", "2026-12-06T10:00"],
    ["2027년 1월 5일 오전 11시 계약", "계약", "2027-01-05T11:00", "2027-01-05T12:00"],
    ["12/24 18:00 크리스마스 파티", "크리스마스 파티", "2026-12-24T18:00", "2026-12-24T19:00"],
    ["점심 약속 내일", "약속", "2026-12-04T12:00", "2026-12-04T13:00"],
    ["2시간 후 전화", "전화", "2026-12-03T12:00", "2026-12-03T13:00"],
  ])("%s", (input, title, start, end) => {
    expect(p(input)).toMatchObject({ title, allDay: false, start, end });
  });

  it("시각이 없으면 종일 일정 (end는 다음 날)", () => {
    expect(p("12월 24일 크리스마스 파티")).toMatchObject({
      title: "크리스마스 파티",
      allDay: true,
      start: "2026-12-24",
      end: "2026-12-25",
    });
    expect(p("다음 달 3일 병원")).toMatchObject({
      title: "병원",
      allDay: true,
      start: "2027-01-03",
    });
    expect(p("토요일 등산")).toMatchObject({ title: "등산", allDay: true, start: "2026-12-05" });
  });

  it("지난 날짜는 내년으로, 지난 시각(날짜 없음)은 내일로", () => {
    expect(p("3월 1일 삼일절")).toMatchObject({ start: "2027-03-01" });
    expect(p("오전 9시 운동")).toMatchObject({ start: "2026-12-04T09:00" });
    expect(p("오후 4시 장보기")).toMatchObject({ start: "2026-12-03T16:00" });
  });

  it("오늘이 그 요일이면 오늘", () => {
    expect(p("목요일 회의")).toMatchObject({ start: "2026-12-03" });
  });

  it("날짜/시간이 없으면 null, 없는 날짜는 무시", () => {
    expect(p("회의록")).toBeNull();
    expect(p("12월 회의록")).toBeNull();
    expect(p("2026년 계약서")).toBeNull();
    expect(parseKoreanEvent("2월 30일 행사", NOW)).toBeNull();
  });

  it("제목이 없으면 '새 일정'", () => {
    expect(p("내일 오후 3시")).toMatchObject({ title: "새 일정" });
  });
});

describe("영어/숫자 (chrono-node en)", () => {
  it("tomorrow 3pm", () => {
    expect(p("dentist tomorrow 3pm")).toMatchObject({
      title: "dentist",
      allDay: false,
      start: "2026-12-04T15:00",
    });
  });

  it("날짜만", () => {
    expect(p("party on Dec 25")).toMatchObject({
      title: "party on",
      allDay: true,
      start: "2026-12-25",
    });
  });

  it("관련 없는 입력은 null", () => {
    expect(p("hello world")).toBeNull();
    expect(p("")).toBeNull();
  });
});
