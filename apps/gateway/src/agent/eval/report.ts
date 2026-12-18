import type { Category, ScenarioOutcome } from "./runner.ts";

// 평가 보고서 (ADR 064): 시나리오별 통과율/점수/스텝/토큰/비용, 실패한 검사 이유.

export interface ScenarioSummary {
  id: string;
  category: Category;
  title: string;
  runs: number;
  passed: number;
  crashes: number;
  avgScore: number;
  avgSteps: number;
  avgToolCalls: number;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
  failures: string[];
}

export interface EvalReport {
  startedAt: string;
  finishedAt: string;
  model: string;
  repeat: number;
  totals: {
    scenarios: number;
    runs: number;
    passed: number;
    passRate: number;
    avgScore: number;
    inputTokens: number;
    outputTokens: number;
    cost: number | null;
  };
  byCategory: Array<{ category: Category; runs: number; passed: number; avgScore: number }>;
  scenarios: ScenarioSummary[];
}

const avg = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const sumCost = (xs: Array<number | null>) =>
  xs.some((x) => x !== null) ? xs.reduce<number>((a, b) => a + (b ?? 0), 0) : null;

export function summarize(
  outcomes: ScenarioOutcome[],
  meta: { startedAt: string; finishedAt: string; model: string; repeat: number },
): EvalReport {
  const byId = new Map<string, ScenarioOutcome[]>();
  for (const o of outcomes) byId.set(o.id, [...(byId.get(o.id) ?? []), o]);
  const scenarios: ScenarioSummary[] = [...byId.values()].map((runs) => {
    const first = runs[0];
    if (first === undefined) throw new Error("empty scenario group");
    const results = runs.flatMap((r) => (r.result === null ? [] : [r.result]));
    const failures = runs.flatMap((r, i) =>
      r.crash !== null
        ? [`#${i + 1} 실행 실패: ${r.crash}`]
        : r.score.checks
            .filter((c) => !c.passed)
            .map((c) => `#${i + 1} ${c.required ? "" : "(선택) "}${c.name}: ${c.reason ?? ""}`),
    );
    return {
      id: first.id,
      category: first.category,
      title: first.title,
      runs: runs.length,
      passed: runs.filter((r) => r.crash === null && r.score.passed).length,
      crashes: runs.filter((r) => r.crash !== null).length,
      avgScore: avg(runs.map((r) => r.score.score)),
      avgSteps: avg(results.map((r) => r.steps)),
      avgToolCalls: avg(results.map((r) => r.toolCalls.length)),
      inputTokens: results.reduce((a, r) => a + r.inputTokens, 0),
      outputTokens: results.reduce((a, r) => a + r.outputTokens, 0),
      cost: sumCost(results.map((r) => r.cost)),
      failures,
    };
  });
  const cats = [...new Set(scenarios.map((s) => s.category))];
  const runsTotal = scenarios.reduce((a, s) => a + s.runs, 0);
  const passedTotal = scenarios.reduce((a, s) => a + s.passed, 0);
  return {
    ...meta,
    totals: {
      scenarios: scenarios.length,
      runs: runsTotal,
      passed: passedTotal,
      passRate: runsTotal === 0 ? 0 : passedTotal / runsTotal,
      avgScore: avg(outcomes.map((o) => o.score.score)),
      inputTokens: scenarios.reduce((a, s) => a + s.inputTokens, 0),
      outputTokens: scenarios.reduce((a, s) => a + s.outputTokens, 0),
      cost: sumCost(scenarios.map((s) => s.cost)),
    },
    byCategory: cats.map((category) => {
      const ss = scenarios.filter((s) => s.category === category);
      const os = outcomes.filter((o) => o.category === category);
      return {
        category,
        runs: ss.reduce((a, s) => a + s.runs, 0),
        passed: ss.reduce((a, s) => a + s.passed, 0),
        avgScore: avg(os.map((o) => o.score.score)),
      };
    }),
    scenarios,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const usd = (x: number | null) => (x === null ? "-" : `$${x.toFixed(4)}`);
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function toMarkdown(r: EvalReport): string {
  const t = r.totals;
  const lines = [
    `# 에이전트 평가 ${r.startedAt.slice(0, 16).replace("T", " ")}`,
    "",
    `- 모델: \`${r.model}\`, 반복 ${r.repeat}회`,
    `- 통과 ${t.passed}/${t.runs} (${pct(t.passRate)}), 평균 점수 ${pct(t.avgScore)}`,
    `- 토큰: 입력 ${t.inputTokens.toLocaleString("en-US")}, 출력 ${t.outputTokens.toLocaleString("en-US")}, 비용 ${usd(t.cost)}`,
    "",
    "## 범주별",
    "",
    "| 범주 | 통과 | 평균 점수 |",
    "|---|---|---|",
    ...r.byCategory.map((c) => `| ${c.category} | ${c.passed}/${c.runs} | ${pct(c.avgScore)} |`),
    "",
    "## 시나리오",
    "",
    "| ID | 범주 | 통과 | 점수 | 스텝 | 도구 | 비용 |",
    "|---|---|---|---|---|---|---|",
    ...r.scenarios.map(
      (s) =>
        `| ${s.id} | ${s.category} | ${s.passed}/${s.runs} | ${pct(s.avgScore)} | ${s.avgSteps.toFixed(1)} | ${s.avgToolCalls.toFixed(1)} | ${usd(s.cost)} |`,
    ),
  ];
  const failed = r.scenarios.filter((s) => s.failures.length > 0);
  if (failed.length > 0) {
    lines.push("", "## 실패한 검사", "");
    for (const s of failed) {
      lines.push(`### ${s.id}: ${s.title}`, "");
      for (const f of s.failures) lines.push(`- ${cell(f).slice(0, 500)}`);
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
