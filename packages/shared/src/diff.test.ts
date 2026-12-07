import { describe, expect, it } from "vitest";
import { diffLines, sideBySide, unifiedDiff } from "./diff.ts";

describe("diffLines / sideBySide (T11.10)", () => {
  it("줄 연산과 좌우 비교 행을 만든다 (삭제/추가 묶음은 같은 줄에)", () => {
    const ops = diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne");
    expect(ops.map((o) => `${o.kind}${o.line}`)).toEqual([" a", "-b", "+B", " c", " d", "+e"]);
    const rows = sideBySide(ops);
    expect(rows.map((r) => r.kind)).toEqual(["same", "change", "same", "same", "add"]);
    expect(rows[1]).toEqual({
      left: { no: 2, text: "b" },
      right: { no: 2, text: "B" },
      kind: "change",
    });
    expect(rows[4]).toEqual({ left: null, right: { no: 5, text: "e" }, kind: "add" });
  });

  it("CRLF는 LF로 맞춰 비교한다", () => {
    expect(diffLines("a\r\nb", "a\nb").every((o) => o.kind === " ")).toBe(true);
  });
});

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
