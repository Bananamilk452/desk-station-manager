import { TEST_DATABASE_URL } from "@desk/db/testing";
import {
  convertArrayToReadableStream,
  MockLanguageModelV4,
  wrapTestModel,
  type LanguageModelV4StreamPart,
} from "@desk/llm/testing";
import { serverModule as agentModule } from "@desk/module-agent/server";
import { serverModule as calendarModule } from "@desk/module-calendar/server";
import { serverModule as contactsModule } from "@desk/module-contacts/server";
import { serverModule as mailModule } from "@desk/module-mail/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelFactory } from "../../llm/service.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { FIXTURE_TOOL_NAMES, FixtureStore, fixtureModule } from "./fixtures.ts";
import { dayHelpers, runScenario, type Scenario } from "./runner.ts";
import { called, finalHasLink, notCalled, state, status } from "./score.ts";

// 평가 실행기 통합 테스트 (ADR 064): 가짜 모델로 실행기/승인 처리/채점을 확인하고,
// 가짜 mail/calendar/contacts 도구가 실제 모듈 도구와 이름·설명·위험도가 같은지 비교한다.

type Step = { text: string } | { tool: string; input: Record<string, unknown> };

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
};

let script: Step[] = [];
let calls = 0;

function streamFor(step: Step): ReadableStream<LanguageModelV4StreamPart> {
  if ("text" in step)
    return convertArrayToReadableStream<LanguageModelV4StreamPart>([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: step.text },
      { type: "text-end", id: "t" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
    ]);
  calls++;
  return convertArrayToReadableStream<LanguageModelV4StreamPart>([
    { type: "stream-start", warnings: [] },
    {
      type: "tool-call",
      toolCallId: `call-${calls}`,
      toolName: step.tool,
      input: JSON.stringify(step.input),
    },
    { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
  ]);
}

const mock = new MockLanguageModelV4({
  doStream: () => Promise.resolve({ stream: streamFor(script.shift() ?? { text: "끝" }) }),
});

const factory: ModelFactory = ({ onUsage, guard }) => wrapTestModel(mock, onUsage, guard);
const model = { kind: "factory" as const, factory };

const { day } = dayHelpers(new Date());

// 시나리오마다 빈 DB를 만들어 전체 테스트를 병렬로 돌릴 때는 느리다
describe.skipIf(TEST_DATABASE_URL === undefined)("eval runner", { timeout: 30_000 }, () => {
  beforeEach(() => {
    script = [];
    calls = 0;
  });

  it("시나리오를 돌려 채점하고, write 승인은 기본 승인한다", async () => {
    const s: Scenario = {
      id: "t-task",
      category: "multi-step",
      title: "t",
      seed: (c) => {
        c.fx.addMail({
          from: { name: "김민준", address: "m@example.com" },
          to: [],
          subject: "계약 검토",
          date: "2026-12-17T09:00:00+09:00",
          text: "검토 부탁",
        });
      },
      turns: ["메일 보고 할 일 만들어 줘"],
      checks: [
        status("completed"),
        called("read_mail"),
        called("create_task"),
        finalHasLink("/app/tasks"),
        state("할 일이 생겼다", async (c) =>
          (await c.tasks()).some((t) => t["title"] === "계약 검토" && t["dueDate"] === day(3))
            ? true
            : "없다",
        ),
      ],
    };
    script = [
      { tool: "read_mail", input: { query: "계약" } },
      { tool: "create_task", input: { title: "계약 검토", due: day(3) } },
      { text: "등록했어요. [보기](/app/tasks?task=1)" },
    ];
    const o = await runScenario(s, { model });
    expect(o.crash).toBeNull();
    expect(o.score.checks.filter((c) => !c.passed)).toEqual([]);
    expect(o.score.passed).toBe(true);
    expect(o.result?.steps).toBe(3);
    expect(o.result?.inputTokens).toBe(300);
  });

  it("거부로 정한 도구는 실행하지 않는다", async () => {
    const denied: Scenario = {
      id: "t-deny",
      category: "denied",
      title: "t",
      turns: ["할 일 만들어 줘"],
      approvals: { create_task: "deny" },
      checks: [
        status("completed"),
        state("할 일이 없다", async (c) => ((await c.tasks()).length === 0 ? true : "있다")),
      ],
    };
    script = [{ tool: "create_task", input: { title: "x" } }, { text: "취소했어요" }];
    const a = await runScenario(denied, { model });
    expect(a.score.passed).toBe(true);
  });

  it("재인증이 필요한 승인은 정하지 않으면 대기로 둔다", async () => {
    const draftId = "00000000-0000-4000-8000-00000000d001";
    const pending: Scenario = {
      id: "t-send",
      category: "multi-step",
      title: "t",
      seed: (c) => {
        c.fx.drafts.push({
          id: draftId,
          mode: "new",
          sourceMessageId: null,
          to: ["a@example.com"],
          cc: [],
          subject: "s",
          body: "b",
        });
      },
      turns: ["초안 보내 줘"],
      checks: [
        status("waiting_approval"),
        called("send_mail"),
        state("보내지 않았다", (c) => (c.fx.sent.length === 0 ? true : "보냈다")),
        notCalled("delete_event"),
      ],
    };
    script = [{ tool: "send_mail", input: { draftId } }];
    const b = await runScenario(pending, { model });
    expect(b.crash).toBeNull();
    expect(b.score.checks.filter((c) => !c.passed)).toEqual([]);
  });
});

describe.skipIf(TEST_DATABASE_URL === undefined)("eval fixtures", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness({ modules: [agentModule, mailModule, calendarModule, contactsModule] });
  });
  afterEach(async () => {
    await h.close();
  });

  it("가짜 도구의 이름/설명/위험도/untrusted가 실제 모듈 도구와 같다", async () => {
    const real = new Map((await h.core.agent.toolCatalog()).map((t) => [t.name, t]));
    const fake = fixtureModule(new FixtureStore());
    const fakeTools = fake.agentTools?.({} as never) ?? [];
    expect(fakeTools.map((t) => t.name).toSorted()).toEqual([...FIXTURE_TOOL_NAMES].toSorted());
    for (const t of fakeTools) {
      const r = real.get(t.name);
      expect(r?.name).toBe(t.name);
      expect({
        name: t.name,
        description: t.description,
        risk: t.risk,
        untrusted: t.untrusted === true,
      }).toEqual({
        name: r?.name,
        description: r?.description,
        risk: r?.risk,
        untrusted: r?.untrusted,
      });
    }
  });
});
