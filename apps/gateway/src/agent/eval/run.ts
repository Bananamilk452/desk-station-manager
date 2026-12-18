import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { PRICE_SNAPSHOT } from "@desk/llm/prices";
import { z } from "zod";
import { summarize, toMarkdown } from "./report.ts";
import { runScenario, type ScenarioOutcome } from "./runner.ts";
import { SCENARIOS } from "./scenarios.ts";

// 실제 모델 평가 CLI (ADR 064): pnpm eval:agent [--only a,b] [--category c] [--repeat N]
// 비용이 드니 CI에서 돌리지 않는다. 키 값은 출력하지 않는다.

const envSchema = z.object({
  TEST_DATABASE_URL: z.string().min(1, "TEST_DATABASE_URL이 필요합니다 (infra/compose.eval.yaml)"),
  EVAL_PROVIDER: z.string().min(1).default("deepseek"),
  EVAL_MODEL: z.string().min(1).default("deepseek-v4-pro"),
  EVAL_API_KEY: z.string().min(1).optional(),
  EVAL_BASE_URL: z.url().optional(),
  EVAL_MEILI_URL: z.url().optional(),
  EVAL_MEILI_KEY: z.string().min(1).optional(),
  /** 시나리오 하나의 예상 입력 토큰 (실행 전 비용 추정용) */
  EVAL_EST_INPUT_TOKENS: z.coerce.number().int().positive().default(40_000),
});

const { values: args } = parseArgs({
  options: {
    only: { type: "string" },
    category: { type: "string" },
    repeat: { type: "string", default: "1" },
  },
});

const out = (s: string) => process.stdout.write(`${s}\n`);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const parsed = envSchema.safeParse(process.env);
if (!parsed.success)
  fail(
    `환경변수 오류: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
  );
const env = parsed.data;
const keyName = `${env.EVAL_PROVIDER.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
const apiKey = env.EVAL_API_KEY ?? process.env[keyName];
if (apiKey === undefined || apiKey === "") fail(`API 키가 없습니다 (EVAL_API_KEY 또는 ${keyName})`);

const repeat = z.coerce.number().int().min(1).max(10).parse(args.repeat);
const only = args.only
  ?.split(",")
  .map((s) => s.trim())
  .filter((s) => s !== "");
const picked = SCENARIOS.filter(
  (s) =>
    (only === undefined || only.includes(s.id)) &&
    (args.category === undefined || s.category === args.category),
);
if (picked.length === 0) fail("고른 시나리오가 없습니다");

const price = PRICE_SNAPSHOT.find(
  (p) => p.providerId === env.EVAL_PROVIDER && p.modelId === env.EVAL_MODEL,
);
const runs = picked.length * repeat;
const model = `${env.EVAL_PROVIDER}/${env.EVAL_MODEL}`;
out(`모델 ${model}, 시나리오 ${picked.length}개 × ${repeat}회 = ${runs}회 실행`);
if (price !== undefined) {
  // 출력은 입력의 5%로 어림한다
  const est = (runs * env.EVAL_EST_INPUT_TOKENS * (price.input + price.output * 0.05)) / 1_000_000;
  out(`예상 비용: 약 ${price.currency} ${est.toFixed(3)} (캐시 미적용 기준 상한에 가깝다)`);
} else out("예상 비용: 단가 정보 없음");
if (!(env.EVAL_MEILI_URL !== undefined && env.EVAL_MEILI_KEY !== undefined))
  out("검색 인덱스 없음: EVAL_MEILI_URL/EVAL_MEILI_KEY가 없으면 메모 검색이 동작하지 않는다");

const startedAt = new Date().toISOString();
const outcomes: ScenarioOutcome[] = [];
let spent = 0;
for (const s of picked) {
  for (let i = 0; i < repeat; i++) {
    const o = await runScenario(s, {
      model: {
        kind: "provider",
        providerId: env.EVAL_PROVIDER,
        modelId: env.EVAL_MODEL,
        apiKey,
        ...(env.EVAL_BASE_URL === undefined ? {} : { baseURL: env.EVAL_BASE_URL }),
      },
      ...(env.EVAL_MEILI_URL !== undefined && env.EVAL_MEILI_KEY !== undefined
        ? { meili: { url: env.EVAL_MEILI_URL, apiKey: env.EVAL_MEILI_KEY } }
        : {}),
    });
    outcomes.push(o);
    spent += o.result?.cost ?? 0;
    const mark = o.crash !== null ? "💥" : o.score.passed ? "✅" : "❌";
    const failed = o.score.checks.filter((c) => !c.passed).map((c) => c.name);
    out(
      `${mark} ${s.id}${repeat > 1 ? ` #${i + 1}` : ""} 점수 ${(o.score.score * 100).toFixed(0)}% ` +
        `스텝 ${o.result?.steps ?? "-"} 비용 $${(o.result?.cost ?? 0).toFixed(4)} (누적 $${spent.toFixed(4)})` +
        (o.crash !== null
          ? ` 실패: ${o.crash}`
          : failed.length > 0
            ? ` 실패: ${failed.join(", ")}`
            : ""),
    );
  }
}

const report = summarize(outcomes, {
  startedAt,
  finishedAt: new Date().toISOString(),
  model,
  repeat,
});
const dir = path.resolve(".eval");
mkdirSync(dir, { recursive: true });
const stamp = startedAt.replace(/[:.]/g, "-");
writeFileSync(path.join(dir, `${stamp}.json`), JSON.stringify({ report, outcomes }, null, 2));
writeFileSync(path.join(dir, `${stamp}.md`), toMarkdown(report));
const t = report.totals;
out(
  `\n통과 ${t.passed}/${t.runs}, 평균 점수 ${(t.avgScore * 100).toFixed(1)}%, 비용 $${(t.cost ?? 0).toFixed(4)}`,
);
out(`보고서: .eval/${stamp}.md`);
process.exit(0);
