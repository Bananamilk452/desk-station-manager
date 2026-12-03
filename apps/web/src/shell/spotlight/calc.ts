import type { MathJsInstance } from "mathjs";

// `=` 계산 (T5.17). mathjs는 처음 쓸 때 불러온다 (번들 분리).
// 보안: mathjs 문서의 권고대로 식 안에서 import/createUnit/evaluate/parse 등을 쓸 수 없게 막는다.
// 계산은 브라우저 안에서만 하고 서버로 보내지 않는다.

type Calculator = Pick<MathJsInstance, "evaluate" | "format">;

export const MAX_EXPR_CHARS = 300;

export type CalcResult = { ok: true; value: string } | { ok: false; error: string };

let instance: Promise<Calculator> | null = null;

function disabled(name: string) {
  return () => {
    throw new Error(`${name}은(는) 쓸 수 없습니다`);
  };
}

async function load(): Promise<Calculator> {
  const { create, all } = await import("mathjs");
  if (all === undefined) throw new Error("mathjs를 불러오지 못했습니다");
  const math = create(all);
  const evaluate = math.evaluate.bind(math);
  math.import(
    {
      import: disabled("import"),
      createUnit: disabled("createUnit"),
      reviver: disabled("reviver"),
      evaluate: disabled("evaluate"),
      parse: disabled("parse"),
      simplify: disabled("simplify"),
      derivative: disabled("derivative"),
      resolve: disabled("resolve"),
      compile: disabled("compile"),
      chain: disabled("chain"),
    },
    { override: true },
  );
  // 위에서 식 안의 evaluate를 막았으므로 미리 묶어 둔 것을 쓴다
  return { evaluate, format: math.format.bind(math) };
}

/** 한국어 입력 습관을 mathjs 식으로: `1,000×3` → `1000*3` */
export function normalizeExpr(expr: string): string {
  return expr
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/[×✕]/g, "*")
    .replace(/÷/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

export async function calculate(expr: string): Promise<CalcResult> {
  const input = normalizeExpr(expr);
  if (input === "") return { ok: false, error: "식을 입력하세요" };
  if (input.length > MAX_EXPR_CHARS) return { ok: false, error: "식이 너무 깁니다" };
  instance ??= load();
  const math = await instance;
  try {
    const result: unknown = math.evaluate(input);
    if (typeof result === "function" || result === undefined)
      return { ok: false, error: "값이 아닙니다" };
    return { ok: true, value: math.format(result, { precision: 12 }) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "계산할 수 없습니다" };
  }
}
