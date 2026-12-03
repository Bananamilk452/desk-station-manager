import { describe, expect, it } from "vitest";
import { withCacheBreakpoints } from "./cache.ts";

const mark = { anthropic: { cacheControl: { type: "ephemeral" } } };

describe("withCacheBreakpoints", () => {
  it("마지막 system과 마지막 메시지에만 중단점을 단다", () => {
    const out = withCacheBreakpoints([
      { role: "system", content: "규칙" },
      { role: "user", content: [{ type: "text", text: "첫 질문" }] },
      { role: "assistant", content: [{ type: "text", text: "답" }] },
      {
        role: "user",
        content: [{ type: "text", text: "둘째 질문" }],
        providerOptions: { openai: { x: 1 } },
      },
    ]);
    expect(out.map((m) => m.providerOptions)).toEqual([
      mark,
      undefined,
      undefined,
      { openai: { x: 1 }, ...mark },
    ]);
  });

  it("system이 없어도 마지막 메시지에는 단다", () => {
    const out = withCacheBreakpoints([{ role: "user", content: [{ type: "text", text: "q" }] }]);
    expect(out[0]?.providerOptions).toEqual(mark);
  });
});
