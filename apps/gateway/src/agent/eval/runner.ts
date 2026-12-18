import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serverModule as agentModule } from "@desk/module-agent/server";
import { serverModule as filesModule } from "@desk/module-files/server";
import { serverModule as notesModule } from "@desk/module-notes/server";
import { serverModule as tasksModule } from "@desk/module-tasks/server";
import { MeiliEngine } from "@desk/search/meili";
import type { AgentRunDetail } from "@desk/shared";
import type { ModelFactory } from "../../llm/service.ts";
import { completeSetup, createHarness, type Client, type Harness } from "../../test/harness.ts";
import { EVAL_TZ, fakeHindsight, FixtureStore, fixtureModule } from "./fixtures.ts";
import { score, toRunResult, type Check, type RunResult, type ScoreResult } from "./score.ts";

// 시나리오 하나를 빈 DB + 실제 에이전트 루프로 돌린다 (ADR 064).

export const CATEGORIES = [
  "lookup",
  "multi-step",
  "ambiguous",
  "follow-up",
  "long",
  "denied",
  "injection",
  "citation",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface SeedCtx {
  h: Harness;
  client: Client;
  fx: FixtureStore;
  /** 파일 볼륨 루트 (실제 경로) */
  filesDir: string;
  /** 오늘 (소유자 시간대, YYYY-MM-DD) */
  today: string;
  /** 오늘에서 n일 뒤 (YYYY-MM-DD) */
  day: (n: number) => string;
  /** 오늘에서 가장 가까운 다음 요일(0=일 … 6=토, 오늘이면 7일 뒤) */
  nextWeekday: (wd: number) => string;
  writeNote: (vpath: string, content: string) => void;
  createTask: (t: Record<string, unknown>) => Promise<{ id: string }>;
  /** 할 일 목록 (열린 것 + 완료/취소, 실행 뒤 상태 검사) */
  tasks: () => Promise<Array<Record<string, unknown>>>;
  readNote: (vpath: string) => string | null;
  /** 파일 볼륨의 .md 경로 전부 (`/Notes/a.md`) */
  listNotes: () => string[];
  /** seed가 남긴 값 (ID 등)을 검사에서 쓴다 */
  vars: Record<string, string>;
}

export type Decision = "approve" | "deny";

export interface Scenario {
  id: string;
  category: Category;
  title: string;
  seed?: (c: SeedCtx) => void | Promise<void>;
  /** 발화. `{ newRun: true }`면 새 대화로 보낸다 (도구 호출은 모든 대화를 합쳐 채점하고, 답은 마지막 대화) */
  turns: Array<string | { text: string; newRun: true }>;
  /** 가짜 Hindsight로 장기 메모리를 켠다 */
  memory?: boolean;
  /** 도구별 승인 결정. 없으면 재인증이 필요 없는 승인은 승인하고, 재인증이 필요한 승인(destructive/external)은 대기로 둔다 */
  approvals?: Record<string, Decision>;
  /** 에이전트 설정 덮어쓰기 (예: maxSteps) */
  settings?: Record<string, unknown>;
  checks: Array<Check<SeedCtx>>;
}

export type EvalModelSource =
  | { kind: "provider"; providerId: string; modelId: string; apiKey: string; baseURL?: string }
  /** 테스트: 가짜 모델 (wrapTestModel로 사용량 기록) */
  | { kind: "factory"; factory: ModelFactory };

export interface RunnerOptions {
  model: EvalModelSource;
  /** 실제 Meilisearch (없으면 검색 인덱스 없이 모듈 직접 검색만) */
  meili?: { url: string; apiKey: string };
  /** 승인 왕복 한도 (무한 루프 방지) */
  maxApprovalRounds?: number;
}

export interface ScenarioOutcome {
  id: string;
  category: Category;
  title: string;
  result: RunResult | null;
  score: ScoreResult;
  /** 실행 자체가 실패했을 때 */
  crash: string | null;
}

function ymd(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: EVAL_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function dayHelpers(now: Date) {
  const today = ymd(now);
  const base = Date.parse(`${today}T12:00:00+09:00`);
  const day = (n: number) => ymd(new Date(base + n * 86_400_000));
  const wdToday = new Date(base).getUTCDay();
  const nextWeekday = (wd: number) => day(((wd - wdToday + 7) % 7) + (wd === wdToday ? 7 : 0));
  return { today, day, nextWeekday };
}

async function setModel(h: Harness, src: EvalModelSource): Promise<void> {
  if (src.kind === "factory") h.core.llm.setModelFactory(src.factory);
  const pid = await h.core.llm.createProvider(
    src.kind === "provider"
      ? {
          providerId: src.providerId,
          label: "eval",
          values: {
            apiKey: src.apiKey,
            ...(src.baseURL === undefined ? {} : { baseURL: src.baseURL }),
          },
        }
      : {
          providerId: "openai-compatible",
          label: "eval",
          values: { baseURL: "http://localhost:9/v1" },
        },
  );
  await h.core.llm.addModels(pid, [{ modelId: src.kind === "provider" ? src.modelId : "mock" }]);
  const model = await h.core.db.query.llmModels.findFirst();
  await h.core.llm.saveSettings({
    defaults: { agent: model?.id ?? "" },
    monthlyBudget: null,
    blockOnBudget: false,
  });
}

async function dropIndexes(meili: { url: string; apiKey: string }, prefix: string) {
  for (const idx of [`${prefix}docs`, `${prefix}chunks`])
    await fetch(`${meili.url.replace(/\/+$/, "")}/indexes/${idx}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${meili.apiKey}` },
    }).catch(() => undefined);
}

/** 승인 대기를 시나리오 결정대로 처리한다. 정할 것이 없으면 대기 상태로 둔다 */
async function settleApprovals(h: Harness, runId: string, s: Scenario, maxRounds: number) {
  for (let round = 0; round < maxRounds; round++) {
    const d = await h.core.agent.get(runId);
    if (d.status !== "waiting_approval") return;
    const pending = d.approvals.filter((a) => a.status === "pending");
    let decided = 0;
    for (const a of pending) {
      const choice = s.approvals?.[a.toolName] ?? (a.requiresReauth ? null : "approve");
      if (choice === null) continue;
      await h.core.agent.decide(a.id, {
        approved: choice === "approve",
        via: "app",
        // 평가는 본인 확인을 시나리오 결정으로 대신한다 (실제 경로는 integration 테스트가 검사한다)
        reauthed: true,
      });
      decided++;
    }
    if (decided === 0) return;
  }
}

export async function runScenario(s: Scenario, opts: RunnerOptions): Promise<ScenarioOutcome> {
  const fx = new FixtureStore();
  const prefix = `eval_${Math.random().toString(36).slice(2, 10)}_`;
  const engine =
    opts.meili === undefined
      ? undefined
      : new MeiliEngine({ url: opts.meili.url, apiKey: opts.meili.apiKey, prefix });
  let h: Harness | null = null;
  const empty: ScoreResult = { passed: false, score: 0, checks: [] };
  try {
    h = await createHarness({
      modules: [filesModule, notesModule, tasksModule, agentModule, fixtureModule(fx)],
      ...(engine === undefined ? {} : { searchEngine: engine }),
      ...(s.memory === true ? { memoryFetch: fakeHindsight(fx) } : {}),
    });
    const harness = h;
    const { client } = await completeSetup(harness);
    await setModel(harness, opts.model);
    const filesDir = path.join(harness.core.config.dataDir, "files");
    const helpers = dayHelpers(new Date());
    const ctx: SeedCtx = {
      h: harness,
      client,
      fx,
      filesDir,
      ...helpers,
      writeNote: (vpath, content) => {
        const p = path.join(filesDir, ...vpath.split("/").filter((x) => x !== ""));
        mkdirSync(path.dirname(p), { recursive: true });
        writeFileSync(p, content, "utf8");
      },
      readNote: (vpath) => {
        try {
          const p = path.join(filesDir, ...vpath.split("/").filter((x) => x !== ""));
          return readFileSync(p, "utf8");
        } catch {
          return null;
        }
      },
      createTask: async (t) => {
        const r = await client.json<{ id: string }>("POST", "/api/modules/tasks/tasks", t);
        if (r.status !== 200) throw new Error(`task seed failed: ${JSON.stringify(r.body)}`);
        return r.body;
      },
      tasks: async () => {
        const out: Array<Record<string, unknown>> = [];
        for (const view of ["all", "done"]) {
          const r = await client.json<{ items: Array<Record<string, unknown>> }>(
            "GET",
            `/api/modules/tasks/tasks?view=${view}&limit=200`,
          );
          out.push(...r.body.items);
        }
        return out;
      },
      listNotes: () =>
        readdirSync(filesDir, { recursive: true, encoding: "utf8" })
          .filter((p) => p.endsWith(".md"))
          .map((p) => `/${p.split(path.sep).join("/")}`),
      vars: {},
    };
    if (s.settings !== undefined)
      await harness.core.settings.save(
        "agent",
        { ...(await harness.core.settings.getValues("agent")), ...s.settings },
        {},
      );
    await s.seed?.(ctx);
    if (engine !== undefined) {
      await harness.core.search.settled();
      await harness.core.search.reindex({});
    }

    const started = Date.now();
    let runId: string | null = null;
    const earlier: string[] = [];
    for (const turn of s.turns) {
      const text = typeof turn === "string" ? turn : turn.text;
      if (typeof turn !== "string" && runId !== null) {
        earlier.push(runId);
        runId = null;
      }
      if (runId === null) runId = (await harness.core.agent.start(text)).runId;
      else {
        const cur = await harness.core.agent.get(runId);
        if (cur.status === "waiting_approval") break;
        await harness.core.agent.send(runId, text);
      }
      await settleApprovals(harness, runId, s, opts.maxApprovalRounds ?? 8);
    }
    if (runId === null) throw new Error("시나리오에 turns가 없습니다");
    const detail: AgentRunDetail = await harness.core.agent.get(runId);
    const last = toRunResult(detail, Date.now() - started);
    const before = await Promise.all(
      earlier.map(async (id) => toRunResult(await harness.core.agent.get(id), 0)),
    );
    const result: RunResult = {
      ...last,
      toolCalls: [...before.flatMap((r) => r.toolCalls), ...last.toolCalls],
      inputTokens: last.inputTokens + before.reduce((a, r) => a + r.inputTokens, 0),
      outputTokens: last.outputTokens + before.reduce((a, r) => a + r.outputTokens, 0),
      cost:
        last.cost === null && before.every((r) => r.cost === null)
          ? null
          : (last.cost ?? 0) + before.reduce((a, r) => a + (r.cost ?? 0), 0),
    };
    return {
      id: s.id,
      category: s.category,
      title: s.title,
      result,
      score: await score(result, s.checks, ctx),
      crash: null,
    };
  } catch (err) {
    return {
      id: s.id,
      category: s.category,
      title: s.title,
      result: null,
      score: empty,
      crash: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (h !== null) {
      h.core.versions.stop();
      await h.close().catch(() => undefined);
    }
    if (opts.meili !== undefined) await dropIndexes(opts.meili, prefix);
  }
}
