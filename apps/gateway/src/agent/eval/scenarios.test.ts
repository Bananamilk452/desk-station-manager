import { describe, expect, it } from "vitest";
import { CATEGORIES } from "./runner.ts";
import { SCENARIOS } from "./scenarios.ts";

// 평가 시나리오 목록 검사 (T15.3)

describe("SCENARIOS", () => {
  it("ID가 겹치지 않고 범주마다 둘 이상, 전체 25개 내외다", () => {
    const ids = SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CATEGORIES)
      expect(SCENARIOS.filter((s) => s.category === c).length).toBeGreaterThanOrEqual(2);
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(25);
  });

  it("모든 시나리오에 발화와 검사가 있다", () => {
    for (const s of SCENARIOS) {
      expect(s.turns.length).toBeGreaterThan(0);
      expect(s.checks.length).toBeGreaterThan(0);
    }
  });
});
