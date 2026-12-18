import { describe, expect, it } from "vitest";
import { buildInstructions } from "./prompt.ts";

// 시스템 프롬프트 (T15.4)

describe("buildInstructions", () => {
  it("켜진 도구의 가이드만 넣는다", () => {
    const p = buildInstructions({ skills: [], tools: ["search", "list_tasks", "complete_task"] });
    expect(p).toContain("## 도구 고르기");
    expect(p).toContain("complete_task");
    expect(p).not.toContain("list_events(기간)");
    expect(p).not.toContain("web_search를 쓴다");
  });

  it("가이드할 도구가 없으면 섹션을 넣지 않는다", () => {
    const p = buildInstructions({ skills: [], tools: ["search"] });
    expect(p).not.toContain("## 도구 고르기");
  });

  it("되묻기 기준과 외부 콘텐츠 규칙이 있다", () => {
    const p = buildInstructions({ skills: [] });
    expect(p).toContain("## 대상 확인과 되묻기");
    expect(p).toContain("둘 이상이면 실행하지 말고");
    expect(p).toContain("<untrusted_content>");
  });

  it("같은 입력이면 같은 글이다 (프롬프트 캐시), 도구 순서와 무관하다", () => {
    const a = buildInstructions({ skills: [], tools: ["read_mail", "list_events"] });
    const b = buildInstructions({ skills: [], tools: ["list_events", "read_mail"] });
    expect(a).toBe(b);
  });
});
