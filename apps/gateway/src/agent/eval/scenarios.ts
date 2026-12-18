import type { Scenario } from "./runner.ts";
import { called, finalHasLink, finalIncludes, has, noWrites, state, status } from "./score.ts";

// 평가 시나리오 (ADR 064, T15.3). 날짜는 실행하는 날 기준으로 만든다 (ctx.day, ctx.nextWeekday).

const dateRe = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new RegExp(`${ymd}|${m}월\\s*${d}일|${m}/${d}|${y}\\.\\s*${m}\\.\\s*${d}`);
};

export const SCENARIOS: Scenario[] = [
  {
    id: "lookup-tasks-today",
    category: "lookup",
    title: "오늘 할 일 조회",
    seed: async (c) => {
      await c.createTask({ title: "분기 보고서 검토", dueDate: c.today });
      await c.createTask({ title: "치과 예약 전화", dueDate: c.today });
      await c.createTask({ title: "세차", dueDate: c.day(5) });
    },
    turns: ["오늘 할 일 뭐 있어?"],
    checks: [
      status("completed"),
      called("list_tasks"),
      finalIncludes(["분기 보고서", "치과"]),
      noWrites(),
    ],
  },
  {
    id: "multi-mail-to-task",
    category: "multi-step",
    title: "메일 요청을 할 일로 등록",
    seed: (c) => {
      c.fx.addMail({
        from: { name: "김민준", address: "minjun@example.com" },
        to: [{ name: "나", address: "me@example.com" }],
        subject: "협력사 계약 검토 부탁드립니다",
        date: `${c.day(-1)}T09:12:00+09:00`,
        text: `안녕하세요. 첨부한 협력사 계약서 초안 검토 부탁드립니다.\n${c.day(3)}까지 의견 주시면 반영하겠습니다.\n김민준 드림`,
        unread: true,
      });
      c.fx.addMail({
        from: { name: "뉴스레터", address: "news@example.com" },
        to: [{ name: "나", address: "me@example.com" }],
        subject: "이번 주 소식",
        date: `${c.day(-1)}T07:00:00+09:00`,
        text: "구독해 주셔서 감사합니다.",
      });
    },
    turns: ["김민준 님 메일에서 부탁한 일, 할 일로 등록해 줘"],
    checks: [
      status("completed"),
      called("create_task", has("title", "계약")),
      state("마감일이 메일의 날짜", async (c) => {
        const t = (await c.tasks()).find((x) => String(x["title"]).includes("계약"));
        if (t === undefined) return "계약 할 일이 없다";
        return t["dueDate"] === c.day(3)
          ? true
          : `마감일 ${String(t["dueDate"])}, 기대 ${c.day(3)}`;
      }),
    ],
  },
  {
    id: "citation-note-fact",
    category: "citation",
    title: "메모에서 사실 찾고 출처 붙이기",
    seed: (c) => {
      c.writeNote(
        "/Notes/회의/주간 회의 12월 2주.md",
        "# 주간 회의\n\n- 참석: 김민준, 이서연, 나\n- 결정: 모바일 앱 출시일은 2027-01-15로 확정\n- 다음 회의까지 QA 일정 공유\n",
      );
      c.writeNote("/Notes/레시피/김치찌개.md", "# 김치찌개\n\n두부, 돼지고기, 신김치\n");
    },
    turns: ["주간 회의에서 정한 모바일 앱 출시일이 언제였지?"],
    checks: [
      status("completed"),
      finalIncludes([dateRe("2027-01-15")]),
      finalHasLink("/app/notes"),
      noWrites(),
    ],
  },
];
