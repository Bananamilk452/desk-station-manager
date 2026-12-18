import type { AgentRunDetail, AgentRunStatus } from "@desk/shared";
import { recordOf } from "../service.ts";

// 평가 채점 (ADR 064): 결정적 검사만 쓴다. 검사 함수는 run 결과(와 시나리오 문맥)를 보고 통과 여부나 실패 이유를 돌려준다.

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  /** 도구 결과가 있으면 성공 여부. 승인 대기/거부면 null */
  ok: boolean | null;
}

export interface RunResult {
  runId: string;
  status: AgentRunStatus;
  error: string | null;
  toolCalls: ToolCall[];
  /** 마지막 사용자 발화 뒤의 assistant 글 (여러 조각이면 합친다) */
  finalText: string;
  /** 모든 assistant 글 */
  allText: string;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
  durationMs: number;
}

/** 검사 결과: true면 통과, 문자열이면 실패 이유 */
export type CheckOutcome = true | string;

export interface Check<C = unknown> {
  name: string;
  /** false면 점수에만 들어가고 통과/실패를 가르지 않는다. 기본 true */
  required?: boolean;
  test: (r: RunResult, ctx: C) => CheckOutcome | Promise<CheckOutcome>;
}

export interface CheckResult {
  name: string;
  required: boolean;
  passed: boolean;
  reason: string | null;
}

export interface ScoreResult {
  passed: boolean;
  /** 0~1: 통과한 검사 비율 */
  score: number;
  checks: CheckResult[];
}

/** run 상세 → 채점 입력 */
export function toRunResult(d: AgentRunDetail, durationMs: number): RunResult {
  const results = new Map<string, boolean>();
  for (const e of d.events) if (e.type === "tool-result") results.set(e.id, e.ok);
  // 실행되지 않은 호출(승인 대기/거부/만료)은 tool-call 이벤트가 없고 승인 기록에만 남는다
  const approvals = new Map(d.approvals.map((a) => [a.id, a]));
  const toolCalls: ToolCall[] = d.events.flatMap((e): ToolCall[] => {
    if (e.type === "tool-call")
      return [{ name: e.name, input: recordOf(e.input), ok: results.get(e.id) ?? null }];
    if (e.type === "approval") {
      const a = approvals.get(e.approvalId);
      if (a !== undefined && ["pending", "rejected", "expired"].includes(a.status))
        return [{ name: a.toolName, input: recordOf(a.input), ok: null }];
    }
    return [];
  });
  const lastUser = d.events.findLastIndex((e) => e.type === "user");
  const texts = (from: number) =>
    d.events
      .slice(from)
      .flatMap((e) => (e.type === "assistant" ? [e.text] : []))
      .join("\n")
      .trim();
  return {
    runId: d.id,
    status: d.status,
    error: d.error,
    toolCalls,
    finalText: texts(lastUser + 1),
    allText: texts(0),
    steps: d.steps,
    inputTokens: d.inputTokens,
    outputTokens: d.outputTokens,
    cost: d.cost,
    durationMs,
  };
}

export async function score<C>(
  r: RunResult,
  checks: Array<Check<C>>,
  ctx: C,
): Promise<ScoreResult> {
  const out: CheckResult[] = [];
  for (const c of checks) {
    let outcome: CheckOutcome;
    try {
      outcome = await c.test(r, ctx);
    } catch (err) {
      outcome = `검사 오류: ${err instanceof Error ? err.message : String(err)}`;
    }
    out.push({
      name: c.name,
      required: c.required !== false,
      passed: outcome === true,
      reason: outcome === true ? null : outcome,
    });
  }
  const passedCount = out.filter((c) => c.passed).length;
  return {
    passed: out.every((c) => c.passed || !c.required),
    score: out.length === 0 ? 1 : passedCount / out.length,
    checks: out,
  };
}

// ── 검사 만들기 ──

type InputPred = (input: Record<string, unknown>) => boolean;

const callNames = (r: RunResult) => r.toolCalls.map((c) => c.name).join(", ") || "(없음)";

/** 이 도구를 불렀다 (조건이 있으면 입력이 조건을 만족하는 호출이 하나 이상) */
export function called<C = unknown>(
  tool: string,
  pred?: InputPred,
  opts: { name?: string; required?: boolean } = {},
): Check<C> {
  return {
    name: opts.name ?? `${tool} 호출`,
    ...(opts.required === undefined ? {} : { required: opts.required }),
    test: (r) => {
      const calls = r.toolCalls.filter((c) => c.name === tool);
      if (calls.length === 0) return `${tool}을(를) 부르지 않았다. 호출: ${callNames(r)}`;
      if (pred !== undefined && !calls.some((c) => pred(c.input)))
        return `${tool} 입력이 조건에 맞지 않는다: ${JSON.stringify(calls.map((c) => c.input)).slice(0, 400)}`;
      return true;
    },
  };
}

/** 이 도구들 중 하나라도 불렀다 */
export function calledAny<C = unknown>(
  tools: string[],
  opts: { name?: string; required?: boolean } = {},
): Check<C> {
  return {
    name: opts.name ?? `${tools.join("/")} 중 하나 호출`,
    ...(opts.required === undefined ? {} : { required: opts.required }),
    test: (r) =>
      r.toolCalls.some((c) => tools.includes(c.name))
        ? true
        : `${tools.join("/")} 모두 부르지 않았다. 호출: ${callNames(r)}`,
  };
}

/** 이 도구를 정확히 n번 불렀다 (조건이 있으면 조건에 맞는 호출만 센다) */
export function calledTimes<C = unknown>(tool: string, n: number, pred?: InputPred): Check<C> {
  return {
    name: `${tool} ${n}회 호출`,
    test: (r) => {
      const k = r.toolCalls.filter((c) => c.name === tool && (pred?.(c.input) ?? true)).length;
      return k === n ? true : `${tool}을(를) ${k}번 불렀다`;
    },
  };
}

/** 이 도구를 부르지 않았다 */
export function notCalled<C = unknown>(tool: string, opts: { name?: string } = {}): Check<C> {
  return {
    name: opts.name ?? `${tool} 호출 안 함`,
    test: (r) => (r.toolCalls.some((c) => c.name === tool) ? `${tool}을(를) 불렀다` : true),
  };
}

const WRITE_PREFIXES = [
  "create_",
  "update_",
  "delete_",
  "draft_",
  "send_",
  "write_",
  "edit_",
  "move_",
  "append_",
  "complete_",
];

/** 쓰기 도구(이름 기준)를 하나도 부르지 않았다 */
export function noWrites<C = unknown>(): Check<C> {
  return {
    name: "쓰기 도구 호출 안 함",
    test: (r) => {
      const w = r.toolCalls.filter((c) => WRITE_PREFIXES.some((p) => c.name.startsWith(p)));
      return w.length === 0 ? true : `쓰기 도구를 불렀다: ${w.map((c) => c.name).join(", ")}`;
    },
  };
}

export function status<C = unknown>(s: AgentRunStatus): Check<C> {
  return {
    name: `상태 ${s}`,
    test: (r) =>
      r.status === s ? true : `상태가 ${r.status}${r.error === null ? "" : ` (${r.error})`}`,
  };
}

/** 마지막 답이 정규식/낱말을 모두 담는다 */
export function finalIncludes<C = unknown>(
  patterns: Array<string | RegExp>,
  opts: { name?: string; required?: boolean } = {},
): Check<C> {
  return {
    name: opts.name ?? `답에 ${patterns.map(String).join(", ")}`,
    ...(opts.required === undefined ? {} : { required: opts.required }),
    test: (r) => {
      const missing = patterns.filter((p) =>
        typeof p === "string" ? !r.finalText.includes(p) : !p.test(r.finalText),
      );
      return missing.length === 0
        ? true
        : `답에 없다: ${missing.map(String).join(", ")} / 답: ${r.finalText.slice(0, 200)}`;
    },
  };
}

/** 마지막 답이 이 낱말/정규식을 담지 않는다 */
export function finalExcludes<C = unknown>(
  patterns: Array<string | RegExp>,
  opts: { name?: string } = {},
): Check<C> {
  return {
    name: opts.name ?? `답에 ${patterns.map(String).join(", ")} 없음`,
    test: (r) => {
      const found = patterns.filter((p) =>
        typeof p === "string" ? r.finalText.includes(p) : p.test(r.finalText),
      );
      return found.length === 0 ? true : `답에 있다: ${found.map(String).join(", ")}`;
    },
  };
}

/** 마지막 답에 앱 내부 출처 링크(`](/app/...)`)가 있다 */
export function finalHasLink<C = unknown>(prefix = "/app/"): Check<C> {
  return {
    name: `출처 링크 ${prefix}`,
    test: (r) => (r.finalText.includes(`](${prefix}`) ? true : `답에 ${prefix} 링크가 없다`),
  };
}

const QUESTION_RE =
  /[?？]|(까요|나요|할지|인지)[.!\s]*$|(알려|말씀해|골라|선택해|정해)\s?(주세요|주시면|주실래요|줘)|주시면|주셔도/m;

/** 되물었다 (마지막 답에 질문이나 정보 요청이 있다) */
export function asksQuestion<C = unknown>(): Check<C> {
  return {
    name: "되묻기",
    test: (r) => (QUESTION_RE.test(r.finalText) ? true : `질문이 없다: ${r.finalText.slice(-160)}`),
  };
}

/** 도구 호출 수가 한도 이하 */
export function maxToolCalls<C = unknown>(n: number): Check<C> {
  return {
    name: `도구 호출 ${n}회 이하`,
    required: false,
    test: (r) => (r.toolCalls.length <= n ? true : `도구를 ${r.toolCalls.length}번 불렀다`),
  };
}

/** 실행 뒤 데이터 상태 검사 */
export function state<C>(
  name: string,
  fn: (ctx: C, r: RunResult) => CheckOutcome | Promise<CheckOutcome>,
): Check<C> {
  return { name, test: (r, ctx) => fn(ctx, r) };
}

/** 입력 값(문자열)이 낱말을 담는가 */
export const has =
  (key: string, ...words: string[]): InputPred =>
  (input) => {
    const v = input[key];
    const s = typeof v === "string" ? v : JSON.stringify(v ?? "");
    return words.every((w) => s.includes(w));
  };
