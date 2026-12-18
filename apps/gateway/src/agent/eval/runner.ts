import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serverModule as agentModule } from "@desk/module-agent/server";
import { serverModule as filesModule } from "@desk/module-files/server";
import { serverModule as notesModule } from "@desk/module-notes/server";
import { serverModule as tasksModule } from "@desk/module-tasks/server";
import { MeiliEngine } from "@desk/search/meili";
import type { AgentRunDetail } from "@desk/shared";
import type { ModelFactory } from "../../llm/service.ts";
import { completeSetup, createHarness, type Client, type Harness } from "../../test/harness.ts";
import { EVAL_TZ, FixtureStore, fixtureModule } from "./fixtures.ts";
import { score, toRunResult, type Check, type RunResult, type ScoreResult } from "./score.ts";

// ?쒕굹由ъ삤 ?섎굹瑜?鍮?DB + ?ㅼ젣 ?먯씠?꾪듃 猷⑦봽濡??뚮┛??(ADR 064).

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
  /** ?뚯씪 蹂쇰ⅷ 猷⑦듃 (?ㅼ젣 寃쎈줈) */
  filesDir: string;
  /** ?ㅻ뒛 (?뚯쑀???쒓컙?, YYYY-MM-DD) */
  today: string;
  /** ?ㅻ뒛?먯꽌 n????(YYYY-MM-DD) */
  day: (n: number) => string;
  /** ?ㅻ뒛?먯꽌 媛??媛源뚯슫 ?ㅼ쓬 ?붿씪(0=????6=?? ?ㅻ뒛?대㈃ 7???? */
  nextWeekday: (wd: number) => string;
  writeNote: (vpath: string, content: string) => void;
  createTask: (t: Record<string, unknown>) => Promise<{ id: string }>;
  /** ????紐⑸줉 (?ㅽ뻾 ???곹깭 寃?? */
  tasks: () => Promise<Array<Record<string, unknown>>>;
  readNote: (vpath: string) => string | null;
}

export type Decision = "approve" | "deny";

export interface Scenario {
  id: string;
  category: Category;
  title: string;
  seed?: (c: SeedCtx) => void | Promise<void>;
  turns: string[];
  /** ?꾧뎄蹂??뱀씤 寃곗젙. ?놁쑝硫??ъ씤利앹씠 ?꾩슂 ?녿뒗 ?뱀씤? ?뱀씤?섍퀬, ?ъ씤利앹씠 ?꾩슂???뱀씤(destructive/external)? ?湲곕줈 ?붾떎 */
  approvals?: Record<string, Decision>;
  checks: Array<Check<SeedCtx>>;
}

export type EvalModelSource =
  | { kind: "provider"; providerId: string; modelId: string; apiKey: string; baseURL?: string }
  /** ?뚯뒪?? 媛吏?紐⑤뜽 (wrapTestModel濡??ъ슜??湲곕줉) */
  | { kind: "factory"; factory: ModelFactory };

export interface RunnerOptions {
  model: EvalModelSource;
  /** ?ㅼ젣 Meilisearch (?놁쑝硫?寃???몃뜳???놁씠 紐⑤뱢 吏곸젒 寃?됰쭔) */
  meili?: { url: string; apiKey: string };
  /** ?뱀씤 ?뺣났 ?쒕룄 (臾댄븳 猷⑦봽 諛⑹?) */
  maxApprovalRounds?: number;
}

export interface ScenarioOutcome {
  id: string;
  category: Category;
  title: string;
  result: RunResult | null;
  score: ScoreResult;
  /** ?ㅽ뻾 ?먯껜媛 ?ㅽ뙣?덉쓣 ??*/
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

/** ?뱀씤 ?湲곕? ?쒕굹由ъ삤 寃곗젙?濡?泥섎━?쒕떎. ??吏꾪뻾?????놁쑝硫?false */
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
        // ?됯???蹂몄씤 ?뺤씤???쒕굹由ъ삤 寃곗젙?쇰줈 ??좏븳??(?ㅼ젣 寃쎈줈??integration ?뚯뒪?멸? 寃?ы븳??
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
        const r = await client.json<{ items: Array<Record<string, unknown>> }>(
          "GET",
          "/api/modules/tasks/tasks?view=all&limit=200",
        );
        return r.body.items;
      },
    };
    await s.seed?.(ctx);
    if (engine !== undefined) {
      await harness.core.search.settled();
      await harness.core.search.reindex({});
    }

    const started = Date.now();
    let runId: string | null = null;
    for (const text of s.turns) {
      if (runId === null) runId = (await harness.core.agent.start(text)).runId;
      else {
        const cur = await harness.core.agent.get(runId);
        if (cur.status === "waiting_approval") break;
        await harness.core.agent.send(runId, text);
      }
      await settleApprovals(harness, runId, s, opts.maxApprovalRounds ?? 8);
    }
    if (runId === null) throw new Error("?쒕굹由ъ삤??turns媛 ?놁뒿?덈떎");
    const detail: AgentRunDetail = await harness.core.agent.get(runId);
    const result = toRunResult(detail, Date.now() - started);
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
