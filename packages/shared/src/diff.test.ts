import { describe, expect, it } from "vitest";
import { unifiedDiff } from "./diff.ts";

describe("unifiedDiff", () => {
  it("같으면 빈 문자열", () => {
    expect(unifiedDiff("a\nb", "a\nb")).toBe("");
  });

  it("바뀐 줄과 앞뒤 문맥을 hunk로 보여 준다", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8"].join("\n");
    const after = ["1", "2", "3", "4", "five", "6", "7", "8"].join("\n");
    expect(unifiedDiff(before, after, { context: 1 })).toBe(
      ["--- a", "+++ b", "@@ -4,3 +4,3 @@", " 4", "-5", "+five", " 6"].join("\n"),
    );
  });

  it("새 파일은 전부 추가", () => {
    expect(unifiedDiff("", "x\ny")).toBe(
      ["--- a", "+++ b", "@@ -1,0 +1,2 @@", "+x", "+y"].join("\n"),
    );
  });

  it("멀리 떨어진 변경은 hunk를 나눈다", () => {
    const a = Array.from({ length: 30 }, (_, i) => String(i));
    const b = [...a];
    b[2] = "x";
    b[25] = "y";
    const d = unifiedDiff(a.join("\n"), b.join("\n"));
    expect(d.match(/^@@/gm)).toHaveLength(2);
  });
});
