import { MockLanguageModelV4 } from "@desk/llm/testing";
import { describe, expect, it } from "vitest";
import { generateStructured, StructuredOutputError, TruncatedOutputError } from "./actions.ts";
import type { ActionPlan } from "./prompts.ts";

// #19: 구조화 결과 생성. 형식 오류는 1회 재시도, 출력 상한에서 잘리면 재시도 없이 잘림으로 보고한다

const usage = {
  inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 300, text: 0, reasoning: 300 },
};

const plan: ActionPlan = {
  purpose: "fast",
  promptVersion: "2",
  system: "분류하라",
  prompt: "[AI 액션: classify]",
  maxOutputTokens: 300,
};

function model(replies: Array<{ text: string; finish: "stop" | "length" }>) {
  const prompts: string[] = [];
  const m = new MockLanguageModelV4({
    doGenerate: (o) => {
      prompts.push(JSON.stringify(o.prompt));
      const r = replies.shift() ?? { text: "", finish: "stop" };
      return Promise.resolve({
        content: r.text === "" ? [] : [{ type: "text", text: r.text }],
        finishReason: { unified: r.finish, raw: r.finish },
        usage,
        warnings: [],
      });
    },
  });
  return { m, prompts };
}

const run = (m: MockLanguageModelV4) =>
  generateStructured({
    model: m,
    plan,
    kind: "classify",
    labels: ["중요", "일반"],
    signal: new AbortController().signal,
  });

describe("generateStructured", () => {
  it("추론만 하다 상한에 걸려 본문이 비면 잘림으로 보고하고 다시 부르지 않는다", async () => {
    const { m, prompts } = model([{ text: "", finish: "length" }]);
    const err = await run(m).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TruncatedOutputError);
    expect((err as Error).message).toContain("출력 상한(300 토큰)");
    expect((err as Error).message).not.toContain("JSON 객체가 없습니다");
    expect(prompts).toHaveLength(1);
  });

  it("상한에 걸렸어도 JSON이 온전하면 결과로 쓴다", async () => {
    const { m } = model([{ text: '{"label":"중요"}', finish: "length" }]);
    expect(await run(m)).toEqual({ kind: "classify", data: { label: "중요" } });
  });

  it("형식 오류면 이유를 붙여 한 번 더 부른다", async () => {
    const { m, prompts } = model([
      { text: "중요한 메일입니다", finish: "stop" },
      { text: '{"label":"일반","confidence":0.7}', finish: "stop" },
    ]);
    expect(await run(m)).toEqual({ kind: "classify", data: { label: "일반", confidence: 0.7 } });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("JSON 하나만 출력하라");
  });

  it("두 번 다 형식 오류면 StructuredOutputError", async () => {
    const { m, prompts } = model([
      { text: '{"label":"없는 라벨"}', finish: "stop" },
      { text: "몰라요", finish: "stop" },
    ]);
    await expect(run(m)).rejects.toBeInstanceOf(StructuredOutputError);
    expect(prompts).toHaveLength(2);
  });
});
