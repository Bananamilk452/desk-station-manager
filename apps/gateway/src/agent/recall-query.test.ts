import type { ModelMessage } from "@desk/llm";
import { describe, expect, it } from "vitest";
import { recallQuery } from "./service.ts";

// 메모리 recall 검색어 (T15.16)

const ctx = "<turn_context>\n지금: 2026년 12월 18일\n</turn_context>";

describe("recallQuery", () => {
  it("긴 발화는 그대로 (턴 맥락 블록은 뺀다)", () => {
    const text = "다음 주 화요일 분기 계획 회의 참석자에게 안건 요청 메일 써 줘";
    const m: ModelMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: ctx },
          { type: "text", text },
        ],
      },
    ];
    expect(recallQuery(m)).toBe(text);
  });

  it("짧은 후속 발화는 앞 답변 일부를 함께 넣는다", () => {
    const m: ModelMessage[] = [
      { role: "user", content: "김민준 님 메일 있어?" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "1", toolName: "read_mail", input: {} }],
      },
      { role: "assistant", content: "네, '견적서 송부드립니다' 메일이 어제 왔어요." },
      { role: "user", content: "응 그거 답장해 줘" },
    ];
    const q = recallQuery(m);
    expect(q).toContain("응 그거 답장해 줘");
    expect(q).toContain("견적서 송부드립니다");
  });

  it("앞 답변이 없으면 발화만", () => {
    expect(recallQuery([{ role: "user", content: "안녕" }])).toBe("안녕");
    expect(recallQuery([])).toBe("");
  });
});
