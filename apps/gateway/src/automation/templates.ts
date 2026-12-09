import { CONDITION_OP_LABEL, type AutomationStep, type Condition } from "@desk/shared";

// 자동화 템플릿 변수 (SPEC 7.20, T12.7). `{{trigger.mail.subject}}`, `{{steps.summary.text}}`, `{{now.date}}`.
// - 없는 변수는 오류다 (빈 문자열로 넘어가지 않는다). `{{a ?? b}}`는 앞에서부터 값이 있는 것을 쓴다.
// - 문자열 전체가 변수 하나면 원래 값(숫자, 배열, 객체)을 그대로 넘긴다. 섞여 있으면 글자로 바꾼다.

export class TemplateError extends Error {
  override name = "TemplateError";
}

export interface TemplateScope {
  trigger: Record<string, unknown>;
  steps: Record<string, unknown>;
  now: Record<string, unknown>;
  rule: Record<string, unknown>;
}

const PATH = String.raw`[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*`;
const EXPR = String.raw`\{\{\s*(${PATH}(?:\s*\?\?\s*${PATH})*)\s*\}\}`;
const TOKEN_RE = new RegExp(EXPR, "g");
const WHOLE_RE = new RegExp(`^${EXPR}$`);
const ROOTS = new Set(["trigger", "steps", "now", "rule"]);
/** 한 값 안의 글자 상한 (템플릿으로 큰 결과를 계속 붙이지 못하게) */
const MAX_RENDERED = 200_000;

function own(o: unknown, key: string): unknown {
  if (Array.isArray(o)) {
    if (!/^\d+$/.test(key)) return key === "length" ? o.length : undefined;
    return o[Number(key)];
  }
  if (o === null || typeof o !== "object") return undefined;
  const v: unknown = Object.getOwnPropertyDescriptor(o, key)?.value;
  return v;
}

/** 경로 값. 없으면 undefined (null은 "값이 null"이다) */
export function lookup(scope: TemplateScope, path: string): unknown {
  const [root, ...rest] = path.split(".");
  if (root === undefined || !ROOTS.has(root)) return undefined;
  const roots: Record<string, unknown> = {
    trigger: scope.trigger,
    steps: scope.steps,
    now: scope.now,
    rule: scope.rule,
  };
  let cur: unknown = roots[root];
  for (const k of rest) {
    cur = own(cur, k);
    if (cur === undefined) return undefined;
  }
  return cur;
}

function alternatives(expr: string): string[] {
  return expr.split("??").map((s) => s.trim());
}

function resolve(scope: TemplateScope, expr: string): { path: string; value: unknown } {
  const alts = alternatives(expr);
  for (const p of alts) {
    const v = lookup(scope, p);
    if (v !== undefined && v !== null && v !== "") return { path: p, value: v };
  }
  // 마지막 후보가 null/""이면 그 값을 쓴다 (없음과 구분)
  const last = alts.at(-1) ?? expr;
  const v = lookup(scope, last);
  if (v === undefined) throw new TemplateError(`변수 {{${expr}}}의 값이 없습니다`);
  return { path: last, value: v };
}

export function stringify(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v, null, 2);
}

export interface RenderOptions {
  /** 변수 값을 감쌀지 (외부 콘텐츠를 프롬프트에 넣을 때 `<untrusted_content>`) */
  wrap?: (path: string, text: string) => string;
  /** 변수 하나뿐인 문자열도 글자로 바꾼다 (입력 칸이 문자열일 때) */
  asString?: boolean;
}

function renderString(s: string, scope: TemplateScope, opts: RenderOptions): unknown {
  const whole = WHOLE_RE.exec(s);
  if (whole?.[1] !== undefined && opts.wrap === undefined && opts.asString !== true)
    return resolve(scope, whole[1]).value;
  const out = s.replace(TOKEN_RE, (_m, expr: string) => {
    const r = resolve(scope, expr);
    const text = stringify(r.value);
    return opts.wrap === undefined ? text : opts.wrap(r.path, text);
  });
  if (out.length > MAX_RENDERED) throw new TemplateError("변수를 채운 값이 너무 깁니다");
  return out;
}

/** 값 안의 모든 문자열 템플릿을 채운다 (배열/객체는 깊게) */
export function render(value: unknown, scope: TemplateScope, opts: RenderOptions = {}): unknown {
  if (typeof value === "string") return renderString(value, scope, opts);
  if (Array.isArray(value)) return value.map((v) => render(v, scope, opts));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = render(v, scope, opts);
    return out;
  }
  return value;
}

/**
 * 입력을 채우고 스키마로 검사한다. 원래 값(숫자, 배열)을 넘겨 보고, 맞지 않으면 모두 글자로 바꿔 다시 본다
 * (`{{steps.list}}`를 문자열 칸에 넣는 경우).
 */
export function renderInput<T>(
  schema: {
    safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown };
  },
  value: unknown,
  scope: TemplateScope,
  opts: RenderOptions = {},
): { success: true; data: T } | { success: false; error: unknown } {
  const first = schema.safeParse(render(value, scope, opts));
  if (first.success) return first;
  const second = schema.safeParse(render(value, scope, { ...opts, asString: true }));
  return second.success ? second : first;
}

/** 값 안에서 쓰는 변수 경로 (`a ?? b`는 둘 다) */
export function refs(value: unknown): string[] {
  const out: string[] = [];
  const visit = (v: unknown) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(TOKEN_RE)) if (m[1] !== undefined) out.push(...alternatives(m[1]));
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(value);
  return out;
}

/** `{{` 가 있는데 형식이 틀린 경우를 찾는다 (오타를 저장 때 알린다) */
export function malformed(value: unknown): string[] {
  const out: string[] = [];
  const visit = (v: unknown) => {
    if (typeof v === "string") {
      const rest = v.replace(TOKEN_RE, "");
      if (rest.includes("{{") || rest.includes("}}")) out.push(v.slice(0, 80));
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(value);
  return out;
}

export const NOW_VARIABLES = ["date", "time", "iso", "weekday", "tomorrow"] as const;
export const RULE_VARIABLES = ["id", "name"] as const;

/**
 * 저장 때 변수 경로 검사. `trigger.*`는 트리거가 선언한 변수(또는 그 아래), `steps.<id>`는 앞 단계만.
 * 문제가 있으면 이유 목록을 돌려준다.
 */
export function checkRef(
  path: string,
  ctx: { triggerVars: string[]; earlierSteps: string[] },
): string | null {
  const [root, first, ...rest] = path.split(".");
  if (root === "trigger") {
    const sub = [first, ...rest].join(".");
    const ok = ctx.triggerVars.some((v) => sub === v || sub.startsWith(`${v}.`));
    return ok ? null : `트리거에 없는 변수입니다: {{${path}}}`;
  }
  if (root === "steps") {
    if (first === undefined || !ctx.earlierSteps.includes(first))
      return `앞 단계에 없는 결과입니다: {{${path}}} (단계 ID를 확인하세요)`;
    return null;
  }
  if (root === "now")
    return first !== undefined && rest.length === 0 && NOW_VARIABLES.some((v) => v === first)
      ? null
      : `알 수 없는 시각 변수입니다: {{${path}}}`;
  if (root === "rule")
    return first !== undefined && rest.length === 0 && RULE_VARIABLES.some((v) => v === first)
      ? null
      : `알 수 없는 규칙 변수입니다: {{${path}}}`;
  return `알 수 없는 변수입니다: {{${path}}}`;
}

/** 실행 시각 변수 (소유자 시간대) */
export function nowScope(now: Date, tz: string): Record<string, unknown> {
  const parts = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const weekday = new Intl.DateTimeFormat("ko-KR", { timeZone: tz, weekday: "long" }).format(now);
  return {
    date: parts(now),
    time,
    iso: now.toISOString(),
    weekday,
    tomorrow: parts(new Date(now.getTime() + 86_400_000)),
  };
}

/** 값이 "있는가" (단계 `when`, 조건 exists) */
export function present(v: unknown): boolean {
  if (v === undefined || v === null || v === "" || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * 단계 실행 조건 (`when`, `whenOp`, `whenValue`). 비교 방식이 없으면 "값 있음"이다.
 * 건너뛸 때는 결과 화면에 쓸 이유를 준다.
 */
export function stepWhen(
  step: Pick<AutomationStep, "when" | "whenOp" | "whenValue">,
  scope: TemplateScope,
): { run: true } | { run: false; reason: string } {
  if (step.when === undefined) return { run: true };
  const op = step.whenOp ?? "exists";
  const value = step.whenValue ?? "";
  if (conditionsMatch([{ path: step.when, op, value }], scope)) return { run: true };
  if (op === "exists") return { run: false, reason: `{{${step.when}}} 값이 없어 건너뜀` };
  const shown = value.length > 40 ? `${value.slice(0, 40)}…` : value;
  return {
    run: false,
    reason: `{{${step.when}}} ${CONDITION_OP_LABEL[op]}${op === "not_exists" ? "" : ` "${shown}"`} 조건이 맞지 않아 건너뜀`,
  };
}

/** 규칙 조건 (모두 맞아야 한다). 정규식은 길이를 제한하고 잘못된 식은 "맞지 않음"으로 본다 */
export function conditionsMatch(conds: Condition[], scope: TemplateScope): boolean {
  return conds.every((c) => {
    const v = lookup(scope, c.path);
    if (c.op === "exists") return present(v);
    if (c.op === "not_exists") return !present(v);
    const text = stringify(v).toLowerCase();
    const want = c.value.toLowerCase();
    switch (c.op) {
      case "contains":
        return text.includes(want);
      case "not_contains":
        return !text.includes(want);
      case "equals":
        return text === want;
      case "not_equals":
        return text !== want;
      case "starts_with":
        return text.startsWith(want);
      default: {
        if (c.value.length > 200) return false;
        try {
          return new RegExp(c.value, "i").test(stringify(v).slice(0, 20_000));
        } catch {
          return false;
        }
      }
    }
  });
}
