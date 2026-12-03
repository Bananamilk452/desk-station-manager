import type { AgentToolRisk, ToolPreview } from "@desk/module-sdk";
import type { AgentToolContext, AgentToolDef } from "@desk/module-sdk/server";
import type { z } from "zod";
import { TOOL_NAME_PATTERN } from "./policy.ts";

// 에이전트 도구 목록 (T6.18). 모듈 매니페스트의 agentTools + 코어 도구(search, 스킬, 메모리) + MCP 도구를 한 형식으로 모은다.

export interface AgentToolEntry {
  name: string;
  description: string;
  /** 실제 적용 위험도 (MCP는 사용자가 낮춘 값) */
  risk: AgentToolRisk;
  /** 원래 위험도 (MCP는 external) */
  baseRisk: AgentToolRisk;
  untrusted: boolean;
  /** zod 스키마 또는 AI SDK jsonSchema() (MCP) */
  inputSchema: z.ZodType | { jsonSchema: unknown };
  execute: (input: unknown, ctx: AgentToolContext) => Promise<unknown>;
  preview?: (input: unknown, ctx: { signal: AbortSignal }) => Promise<ToolPreview>;
  riskFor?: (input: unknown) => AgentToolRisk | Promise<AgentToolRisk>;
  userFields?: Array<{ name: string; label: string; secret?: boolean }>;
  /** 표시용 출처 (`mail`, `core`, `mcp:github`) */
  source: string;
  /** 저장 제외 모듈 판단용 */
  moduleId: string | null;
  /** MCP 호출 수 제한 대상 */
  mcp?: boolean;
}

/** 모듈 도구 → 엔트리. 이름 규칙/중복은 gateway 시작 시 검사한다 */
export function fromModuleTool(t: AgentToolDef & { moduleId: string }): AgentToolEntry {
  const { preview, riskFor } = t;
  return {
    name: t.name,
    description: t.description,
    risk: t.risk,
    baseRisk: t.risk,
    untrusted: t.untrusted === true,
    inputSchema: t.input,
    execute: (input, ctx) => t.execute(input, ctx),
    ...(preview === undefined ? {} : { preview: (input, ctx) => preview(input, ctx) }),
    ...(riskFor === undefined ? {} : { riskFor: (input) => riskFor(input) }),
    ...(t.userFields === undefined ? {} : { userFields: t.userFields }),
    source: t.moduleId,
    moduleId: t.moduleId,
  };
}

export function checkToolNames(entries: AgentToolEntry[]): void {
  const seen = new Set<string>();
  for (const e of entries) {
    if (!TOOL_NAME_PATTERN.test(e.name)) throw new Error(`에이전트 도구 이름 형식 오류: ${e.name}`);
    if (seen.has(e.name)) throw new Error(`에이전트 도구 이름 중복: ${e.name}`);
    seen.add(e.name);
  }
}
