import type { AgentToolRisk } from "@desk/module-sdk";
import type { StepMode } from "@desk/shared";

// 자동화 무인 실행 정책 (SPEC 7.20, T12.8, T12.9) 🔒
// - read 동작과 알림: 바로 실행
// - write: 규칙 허용 목록에 있는 도구만 자동 실행, 나머지는 "제안"(승인 후 실행)
// - destructive / external: 허용 목록과 상관없이 항상 승인 + 본인 확인
// - 외부 콘텐츠를 읽은 실행에서는 원래 external인 도구(위험도를 낮춘 MCP 도구 포함)도 항상 승인 + 본인 확인
// 허용 목록은 저장할 때도 검사하지만(write만), 실행할 때 이 함수가 다시 판단한다. DB에 직접 넣은 값도 우회하지 못한다.

export interface ModeInput {
  /** 입력에 따라 올린 실제 위험도 (riskFor 포함) */
  risk: AgentToolRisk;
  /** 도구가 원래 선언한 위험도 */
  baseRisk: AgentToolRisk;
  /** 도구 이름 (코어 알림/AI 동작은 null) */
  tool: string | null;
  allowlist: readonly string[];
  tainted: boolean;
}

export function decideMode(i: ModeInput): StepMode {
  if (i.risk === "destructive" || i.risk === "external") return "approve";
  if (i.tainted && i.baseRisk === "external") return "approve";
  if (i.baseRisk === "destructive" || i.baseRisk === "external") return "approve";
  if (i.risk === "write")
    return i.tool !== null && i.allowlist.includes(i.tool) ? "auto" : "suggest";
  return "auto";
}

/** 허용 목록 검사: 알려진 write 도구만. 문제가 있으면 이유 */
export function allowlistErrors(
  entries: readonly string[],
  tools: ReadonlyMap<string, { risk: AgentToolRisk; baseRisk: AgentToolRisk }>,
): string[] {
  const out: string[] = [];
  for (const name of entries) {
    const t = tools.get(name);
    if (t === undefined) out.push(`허용 목록의 '${name}'은 없는 도구입니다`);
    else if (t.risk !== "write" || t.baseRisk !== "write")
      out.push(
        `허용 목록에는 write 도구만 넣을 수 있습니다: '${name}'은 ${t.risk === "read" ? "읽기 도구라 필요 없습니다" : `${t.risk} 등급이라 항상 승인이 필요합니다`}`,
      );
  }
  return out;
}

/** 허용 목록이 바뀌었는가 (순서 무시) */
export function allowlistChanged(before: readonly string[], after: readonly string[]): boolean {
  const a = new Set(before);
  const b = new Set(after);
  if (a.size !== b.size) return true;
  for (const x of a) if (!b.has(x)) return true;
  return false;
}
