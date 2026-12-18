import { describe, expect, it } from "vitest";
import { wrapUpNeeded } from "./service.ts";

// 마지막 단계 정리 조건 (T15.6)

describe("wrapUpNeeded", () => {
  const base = { remaining: 5, tokens: 0, maxTokens: 1000 };

  it("스텝 한도의 마지막 스텝에서 마무리한다", () => {
    expect(wrapUpNeeded({ ...base, stepNumber: 3 })).toBe(false);
    expect(wrapUpNeeded({ ...base, stepNumber: 4 })).toBe(true);
  });

  it("스텝이 하나뿐이면 도구를 쓸 수 있게 둔다", () => {
    expect(wrapUpNeeded({ ...base, remaining: 1, stepNumber: 0 })).toBe(false);
  });

  it("토큰 예산 90%를 넘으면 둘째 스텝부터 마무리한다", () => {
    expect(wrapUpNeeded({ ...base, stepNumber: 1, tokens: 899 })).toBe(false);
    expect(wrapUpNeeded({ ...base, stepNumber: 1, tokens: 900 })).toBe(true);
    // 첫 스텝은 도구를 쓸 수 있다 (예산이 거의 찬 대화에서도 한 번은 일한다)
    expect(wrapUpNeeded({ ...base, stepNumber: 0, tokens: 950 })).toBe(false);
  });
});
