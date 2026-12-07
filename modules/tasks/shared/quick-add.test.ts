import { describe, expect, it } from "vitest";
import { describeRrule, parseQuickAdd } from "./quick-add.ts";

// T10.8: 빠른 추가 문법. 날짜 계산은 로컬 시각 기준이라 로컬 생성자로 고정한다
const NOW = new Date(2026, 11, 7, 10, 0); // 2026-12-07(월) 10:00

describe("parseQuickAdd", () => {
  it("자연어 마감 + 태그 + 프로젝트 + 우선순위", () => {
    const r = parseQuickAdd("내일 오후 3시 보고서 제출 #업무 #분기 +회사 !높음", NOW);
    expect(r).toMatchObject({
      title: "보고서 제출",
      tags: ["업무", "분기"],
      projectName: "회사",
      priority: 3,
      dueDate: "2026-12-08",
      dueTime: "15:00",
      rrule: null,
    });
  });

  it("날짜만 있으면 시각 없음, 숫자/느낌표 우선순위", () => {
    expect(parseQuickAdd("12월 24일 선물 사기 !4", NOW)).toMatchObject({
      title: "선물 사기",
      dueDate: "2026-12-24",
      dueTime: null,
      priority: 4,
    });
    expect(parseQuickAdd("우유 사기 !!", NOW)).toMatchObject({ title: "우유 사기", priority: 3 });
  });

  it("마감 없는 할 일", () => {
    expect(parseQuickAdd("책 정리 #집", NOW)).toMatchObject({
      title: "책 정리",
      dueDate: null,
      dueTime: null,
      tags: ["집"],
    });
  });

  it("반복: 매주 월요일은 요일을 첫 마감으로 쓴다", () => {
    expect(parseQuickAdd("매주 금요일 주간 보고", NOW)).toMatchObject({
      title: "주간 보고",
      rrule: "FREQ=WEEKLY;BYDAY=FR",
      dueDate: "2026-12-11",
    });
  });

  it("반복: 매일 + 시각, 날짜가 없으면 오늘부터", () => {
    expect(parseQuickAdd("매일 운동", NOW)).toMatchObject({
      title: "운동",
      rrule: "FREQ=DAILY",
      dueDate: "2026-12-07",
    });
    expect(parseQuickAdd("평일 오전 9시 스탠드업", NOW)).toMatchObject({
      title: "스탠드업",
      rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      dueTime: "09:00",
    });
  });

  it("영어 표현", () => {
    expect(parseQuickAdd("call mom tomorrow 5pm #family", NOW)).toMatchObject({
      title: "call mom",
      tags: ["family"],
      dueDate: "2026-12-08",
      dueTime: "17:00",
    });
  });
});

describe("describeRrule", () => {
  it("자주 쓰는 규칙을 한국어로", () => {
    expect(describeRrule("FREQ=DAILY")).toBe("매일");
    expect(describeRrule("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR")).toBe("평일마다");
    expect(describeRrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO")).toBe("2주마다 월요일");
    expect(describeRrule("FREQ=MONTHLY;COUNT=3")).toBe("매월 (3회)");
  });
});
