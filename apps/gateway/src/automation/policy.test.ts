import { describe, expect, it } from "vitest";
import { gateFor } from "../agent/policy.ts";
import { allowlistChanged, allowlistErrors, decideMode } from "./policy.ts";

// 🔒 무인 실행 정책 (SPEC 7.20, T12.8, T12.9)

const base = { tool: "create_task", allowlist: [] as string[], tainted: false };

describe("decideMode", () => {
  it("read와 알림은 바로, write는 허용 목록만 자동, 나머지는 제안", () => {
    expect(decideMode({ ...base, risk: "read", baseRisk: "read" })).toBe("auto");
    expect(decideMode({ ...base, tool: null, risk: "read", baseRisk: "read" })).toBe("auto");
    expect(decideMode({ ...base, risk: "write", baseRisk: "write" })).toBe("suggest");
    expect(
      decideMode({ ...base, risk: "write", baseRisk: "write", allowlist: ["create_task"] }),
    ).toBe("auto");
  });

  it("destructive/external은 허용 목록에 있어도 항상 승인 + 본인 확인", () => {
    for (const risk of ["destructive", "external"] as const) {
      expect(
        decideMode({
          ...base,
          tool: "delete_task",
          risk,
          baseRisk: risk,
          allowlist: ["delete_task"],
        }),
      ).toBe("approve");
    }
    // 입력 때문에 올라간 위험도 (덮어쓰기 → destructive)
    expect(
      decideMode({
        ...base,
        tool: "create_document",
        risk: "destructive",
        baseRisk: "write",
        allowlist: ["create_document"],
      }),
    ).toBe("approve");
    // 위험도를 낮춘 MCP 도구(원래 external)도 자동화에서는 항상 승인
    expect(
      decideMode({
        ...base,
        tool: "mcp__x__y",
        risk: "write",
        baseRisk: "external",
        allowlist: ["mcp__x__y"],
      }),
    ).toBe("approve");
  });
});

describe("allowlistErrors", () => {
  const tools = new Map([
    ["create_task", { risk: "write" as const, baseRisk: "write" as const }],
    ["list_tasks", { risk: "read" as const, baseRisk: "read" as const }],
    ["delete_task", { risk: "destructive" as const, baseRisk: "destructive" as const }],
    ["send_mail", { risk: "external" as const, baseRisk: "external" as const }],
    ["mcp__gh__issue", { risk: "write" as const, baseRisk: "external" as const }],
  ]);
  it("write 도구만 넣을 수 있다", () => {
    expect(allowlistErrors(["create_task"], tools)).toEqual([]);
    expect(allowlistErrors(["delete_task"], tools)[0]).toMatch(/destructive/);
    expect(allowlistErrors(["send_mail"], tools)[0]).toMatch(/external/);
    expect(allowlistErrors(["mcp__gh__issue"], tools)).toHaveLength(1);
    expect(allowlistErrors(["list_tasks"], tools)[0]).toMatch(/읽기/);
    expect(allowlistErrors(["nope"], tools)[0]).toMatch(/없는 도구/);
  });
  it("변경 여부는 순서를 보지 않는다", () => {
    expect(allowlistChanged(["a", "b"], ["b", "a"])).toBe(false);
    expect(allowlistChanged(["a"], ["a", "b"])).toBe(true);
    expect(allowlistChanged(["a"], ["b"])).toBe(true);
  });
});

const g = (risk: "read" | "write" | "destructive" | "external", baseRisk = risk, tainted = false) =>
  gateFor({ risk, baseRisk, tainted, autoAllowed: true });

describe("gateFor + 자동화 허용 목록 (규칙 안의 에이전트 실행)", () => {
  it("write만 autoAllowed로 승인 없이, destructive/external과 낮춘 external(MCP)은 승인", () => {
    expect(g("write")).toBe("auto");
    expect(g("destructive")).toBe("approve_reauth");
    expect(g("external")).toBe("approve_reauth");
    // 오염된 run의 낮춘 MCP 도구는 승인 (ADR 058: 재인증 없음)
    expect(g("write", "external", true)).toBe("approve");
    expect(g("read", "external", true)).toBe("approve");
    expect(g("write", "external", false)).toBe("approve");
    expect(gateFor({ risk: "write", baseRisk: "write", tainted: false })).toBe("approve");
  });
});
