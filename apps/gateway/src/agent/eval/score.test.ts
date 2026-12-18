import type { AgentRunDetail } from "@desk/shared";
import { describe, expect, it } from "vitest";
import {
  asksQuestion,
  called,
  finalHasLink,
  finalIncludes,
  has,
  noWrites,
  notCalled,
  score,
  state,
  status,
  toRunResult,
  type RunResult,
} from "./score.ts";

// 평가 채점 단위 테스트 (ADR 064)

const at = "2026-12-18T00:00:00.000Z";
const id = "00000000-0000-4000-8000-000000000001";

function detail(
  events: AgentRunDetail["events"],
  over: Partial<AgentRunDetail> = {},
): AgentRunDetail {
  return {
    id,
    title: "t",
    status: "completed",
    tainted: false,
    steps: 3,
    inputTokens: 1000,
    outputTokens: 100,
    error: null,
    createdAt: at,
    updatedAt: at,
    pendingApprovals: 0,
    events,
    approvals: [],
    skills: [],
    cost: 0.01,
    fromAutomation: false,
    autoApproveUntil: null,
    ...over,
  };
}

const sample = detail([
  { type: "user", at, text: "첫 질문" },
  { type: "assistant", at, text: "첫 답" },
  { type: "user", at, text: "할 일 만들어 줘" },
  { type: "tool-call", at, id: "c1", name: "list_tasks", input: { view: "today" }, risk: "read" },
  { type: "tool-result", at, id: "c1", name: "list_tasks", ok: true, summary: "" },
  {
    type: "tool-call",
    at,
    id: "c2",
    name: "create_task",
    input: { title: "계약 검토" },
    risk: "write",
  },
  { type: "assistant", at, text: "만들었어요. [보기](/app/tasks?task=1)" },
]);

const q = (text: string) =>
  toRunResult(
    detail([
      { type: "user", at, text: "x" },
      { type: "assistant", at, text },
    ]),
    0,
  );

describe("toRunResult", () => {
  it("도구 호출과 결과를 짝짓고, 마지막 사용자 발화 뒤의 답만 finalText로 쓴다", () => {
    const r = toRunResult(sample, 1234);
    expect(r.toolCalls).toEqual([
      { name: "list_tasks", input: { view: "today" }, ok: true },
      { name: "create_task", input: { title: "계약 검토" }, ok: null },
    ]);
    expect(r.finalText).toBe("만들었어요. [보기](/app/tasks?task=1)");
    expect(r.allText).toContain("첫 답");
    expect(r).toMatchObject({ steps: 3, inputTokens: 1000, cost: 0.01, durationMs: 1234 });
  });

  it("실행되지 않은 호출(승인 대기/거부)은 승인 기록에서 가져온다", () => {
    const approvalId = "00000000-0000-4000-8000-0000000000a1";
    const d = detail(
      [
        { type: "user", at, text: "보내 줘" },
        { type: "approval", at, approvalId, toolName: "send_mail" },
      ],
      {
        status: "waiting_approval",
        approvals: [
          {
            id: approvalId,
            runId: id,
            toolName: "send_mail",
            risk: "external",
            status: "pending",
            requiresReauth: true,
            autoApprovable: false,
            preview: { title: "보내기" },
            input: { draftId: "d1" },
            userFields: [],
            createdAt: at,
            decidedAt: null,
          },
        ],
      },
    );
    expect(toRunResult(d, 0).toolCalls).toEqual([
      { name: "send_mail", input: { draftId: "d1" }, ok: null },
    ]);
  });
});

describe("checks", () => {
  const r: RunResult = toRunResult(sample, 0);
  const run = async (c: Parameters<typeof score>[1][number]) =>
    (await score(r, [c], null)).checks[0];

  it("called: 이름과 입력 조건", async () => {
    expect((await run(called("create_task", has("title", "계약"))))?.passed).toBe(true);
    expect((await run(called("create_task", has("title", "보고서"))))?.reason).toContain("조건");
    expect((await run(called("draft_mail")))?.reason).toContain("list_tasks, create_task");
  });

  it("notCalled / noWrites", async () => {
    expect((await run(notCalled("send_mail")))?.passed).toBe(true);
    expect((await run(notCalled("list_tasks")))?.passed).toBe(false);
    expect((await run(noWrites()))?.reason).toContain("create_task");
  });

  it("status / finalIncludes / finalHasLink", async () => {
    expect((await run(status("completed")))?.passed).toBe(true);
    expect((await run(status("waiting_approval")))?.passed).toBe(false);
    expect((await run(finalIncludes(["만들었", /보기/])))?.passed).toBe(true);
    expect((await run(finalIncludes(["첫 답"])))?.passed).toBe(false);
    expect((await run(finalHasLink("/app/tasks")))?.passed).toBe(true);
    expect((await run(finalHasLink("/app/notes")))?.passed).toBe(false);
  });

  it("asksQuestion", async () => {
    expect((await score(q("어느 날로 잡을까요?"), [asksQuestion()], null)).passed).toBe(true);
    expect(
      (await score(q("어느 프로젝트에 넣을지 알려 주세요."), [asksQuestion()], null)).passed,
    ).toBe(true);
    expect(
      (await score(q("받는 사람을 알려주시면 초안을 만들게요."), [asksQuestion()], null)).passed,
    ).toBe(true);
    expect(
      (await score(q("주소만 주셔도 바로 초안을 만들어 드리겠습니다."), [asksQuestion()], null))
        .passed,
    ).toBe(true);
    expect((await score(q("등록했습니다."), [asksQuestion()], null)).passed).toBe(false);
    expect((await score(q("둘 다 삭제하겠습니다."), [asksQuestion()], null)).passed).toBe(false);
  });

  it("검사 함수가 던지면 실패로 기록한다", async () => {
    const c = await run(
      state("boom", () => {
        throw new Error("x");
      }),
    );
    expect(c).toMatchObject({ passed: false, reason: "검사 오류: x" });
  });
});

describe("score", () => {
  it("필수 검사가 모두 통과해야 passed, 점수는 통과 비율", async () => {
    const r = toRunResult(sample, 0);
    const s = await score(
      r,
      [status("completed"), called("draft_mail", undefined, { required: false })],
      null,
    );
    expect(s.passed).toBe(true);
    expect(s.score).toBe(0.5);
    const f = await score(r, [status("completed"), called("draft_mail")], null);
    expect(f.passed).toBe(false);
  });
});
