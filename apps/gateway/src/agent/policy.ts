import { createHash } from "node:crypto";
import type { AgentToolRisk } from "@desk/module-sdk";

// 에이전트 도구 승인 정책 (T6.20, T6.22, SPEC 7.10) 🔒
// - read: 즉시 실행
// - write: 미리보기 + 승인 (앱 또는 알림 액션)
// - destructive / external: 승인 + 재인증 (앱에서만)
// - 외부 콘텐츠를 읽은 run(tainted)에서는 사용자가 위험도를 낮춘 MCP 도구(원래 external)도 승인을 받는다 (ADR 058).
//   read로 낮춘 도구는 승인 카드에서 "이 대화에서 자동 승인"을 고를 수 있다 (runAllowed).

export type ApprovalGate = "auto" | "approve" | "approve_reauth";

const MCP_TOOL_PREFIX = "mcp__";

const ORDER: Record<AgentToolRisk, number> = { read: 0, write: 1, destructive: 2, external: 3 };

export function maxRisk(...risks: AgentToolRisk[]): AgentToolRisk {
  let out: AgentToolRisk = "read";
  for (const r of risks) if (ORDER[r] > ORDER[out]) out = r;
  return out;
}

export interface GateInput {
  /** 실제 적용 위험도 (riskFor로 올린 값 포함, 사용자가 낮춘 값 포함) */
  risk: AgentToolRisk;
  /** 도구가 원래 선언한 위험도 (MCP는 external) */
  baseRisk: AgentToolRisk;
  tainted: boolean;
  /**
   * 자동화 허용 목록에 있는 도구 (ADR 050). write만 승인 없이 실행한다.
   * destructive/external(원래 위험도 포함)은 이 값과 상관없이 승인 + 재인증이다.
   */
  autoAllowed?: boolean;
  /** 이 대화에서 사용자가 "자동 승인"을 고른 도구 (오염된 run의 read MCP 도구만 효과가 있다) */
  runAllowed?: boolean;
}

export function gateFor(i: GateInput): ApprovalGate {
  if (i.risk === "destructive" || i.risk === "external") return "approve_reauth";
  if (i.tainted && i.baseRisk === "external")
    return i.risk === "read" && i.runAllowed === true ? "auto" : "approve";
  if (i.risk === "write")
    return i.autoAllowed === true && i.baseRisk === "write" ? "auto" : "approve";
  return "auto";
}

/**
 * 승인 카드에서 "이 대화에서 자동 승인"을 고를 수 있는가: read로 낮춘 MCP 도구가 오염 때문에 승인을 받는 경우만.
 * read 위험도의 승인 요청은 그 경우에만 생긴다 (gateFor)
 */
export function canAutoApprove(a: {
  toolName: string;
  risk: string;
  requiresReauth: boolean;
}): boolean {
  return a.toolName.startsWith(MCP_TOOL_PREFIX) && a.risk === "read" && !a.requiresReauth;
}

/** 승인 카드 내용 해시. 키 순서에 상관없이 같은 값이면 같은 해시 */
export function previewHash(toolName: string, input: unknown, preview: unknown): string {
  return createHash("sha256").update(stableStringify({ toolName, input, preview })).digest("hex");
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const entries = Object.entries(v)
    .filter(([, x]) => x !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stableStringify(x)}`).join(",")}}`;
}

export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
