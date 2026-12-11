import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import {
  convertArrayToReadableStream,
  MockLanguageModelV4,
  wrapTestModel,
  type LanguageModelV4StreamPart,
} from "@desk/llm/testing";
import { serverModule as agentModule } from "@desk/module-agent/server";
import { serverModule as aiActionsModule } from "@desk/module-ai-actions/server";
import { serverModule as automationModule } from "@desk/module-automation/server";
import { serverModule as notesModule } from "@desk/module-notes/server";
import { defineModule } from "@desk/module-sdk";
import {
  defineServerModule,
  defineTrigger,
  type AgentToolDef,
  type ModuleContext,
} from "@desk/module-sdk/server";
import { serverModule as tasksModule } from "@desk/module-tasks/server";
import type { AutomationRule, DryRunResult, RunDetail, RuleInput } from "@desk/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PostRequest, PostResponse } from "../automation/outbound.ts";
import { signBody } from "../automation/webhook.ts";
import {
  completeSetup,
  createHarness,
  ORIGIN,
  type Client,
  type Harness,
} from "../test/harness.ts";

// 12단계 자동화 통합 테스트 (T12.3~T12.14) 🔒
// 무인 실행 정책(read/알림 즉시, write는 허용 목록만, destructive/external은 항상 승인 + 재인증), 드라이런 무쓰기,
// 웹훅 인증, 안전장치(동시 실행/한도/자기 트리거/연쇄/연속 실패/일시정지), 에이전트 단계 도구 범위, AI 금지.

const usage = {
  inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};
let generated: string[] = [];
let generateCalls = 0;
let truncateNext = false;
type Step = { text: string } | { tool: string; input: Record<string, unknown> };
let script: Step[] = [];
let toolCalls = 0;
const streamFor = (step: Step): ReadableStream<LanguageModelV4StreamPart> =>
  "text" in step
    ? convertArrayToReadableStream<LanguageModelV4StreamPart>([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: step.text },
        { type: "text-end", id: "t" },
        { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
      ])
    : convertArrayToReadableStream<LanguageModelV4StreamPart>([
        { type: "stream-start", warnings: [] },
        {
          type: "tool-call",
          toolCallId: `c-${++toolCalls}`,
          toolName: step.tool,
          input: JSON.stringify(step.input),
        },
        { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
      ]);
const agentTools: string[][] = [];
const mock = new MockLanguageModelV4({
  doStream: (o) => {
    agentTools.push((o.tools ?? []).map((t) => t.name));
    return Promise.resolve({ stream: streamFor(script.shift() ?? { text: "에이전트 끝" }) });
  },
  doGenerate: () => {
    generateCalls++;
    // 추론 모델이 출력 상한을 추론에 다 써서 본문 없이 잘린 응답 (#19)
    const truncated = truncateNext;
    truncateNext = false;
    return Promise.resolve({
      content: truncated ? [] : [{ type: "text", text: generated.shift() ?? "- 오늘 요약" }],
      finishReason: truncated
        ? { unified: "length", raw: "length" }
        : { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    });
  },
});

// 테스트 모듈: 도구 부작용을 기록하고 트리거를 직접 낸다
const executed: string[] = [];
let testCtx: ModuleContext | null = null;
let makeLabel = "A";
const testModule = defineServerModule({
  manifest: defineModule({ id: "autotest", name: "test", version: "0.0.0", icon: "x" }),
  init: (ctx) => {
    testCtx = ctx;
    return Promise.resolve();
  },
  agentTools: () =>
    [
      {
        name: "list_things",
        description: "읽기",
        risk: "read",
        input: z.object({ q: z.string().default("") }),
        execute: (i: { q: string }) => {
          executed.push(`list:${i.q}`);
          return Promise.resolve({ items: ["하나", "둘"] });
        },
      },
      {
        name: "peek_thing",
        description: "외부 내용 읽기",
        risk: "read",
        untrusted: true,
        input: z.object({}),
        execute: () => Promise.resolve({ text: "외부 글" }),
      },
      {
        name: "make_thing",
        description: "쓰기",
        risk: "write",
        input: z.object({ title: z.string() }),
        preview: (i: { title: string }) =>
          Promise.resolve({
            title: "만들기",
            fields: [{ label: "제목", value: `${i.title}/${makeLabel}` }],
          }),
        execute: (i: { title: string }, c: { actor?: string }) => {
          executed.push(`make:${i.title}:${c.actor ?? ""}`);
          // 자동화 단계 안에서 생긴 트리거 이벤트 (자기 트리거 방지 확인용)
          testCtx?.automation.emit("autotest.ping", { data: { ping: { text: "from-make" } } });
          return Promise.resolve({ ok: true, title: i.title });
        },
      },
      {
        name: "drop_thing",
        description: "지우기",
        risk: "destructive",
        input: z.object({ id: z.string() }),
        execute: (i: { id: string }) => {
          executed.push(`drop:${i.id}`);
          return Promise.resolve({ ok: true });
        },
      },
      {
        name: "send_thing",
        description: "외부 발송",
        risk: "external",
        input: z.object({ to: z.string() }),
        execute: (i: { to: string }) => {
          executed.push(`send:${i.to}`);
          return Promise.resolve({ ok: true });
        },
      },
      {
        name: "fail_thing",
        description: "항상 실패",
        risk: "read",
        input: z.object({}),
        execute: () => Promise.reject(new Error("의도한 실패")),
      },
    ] as AgentToolDef[],
  automation: () => ({
    triggers: [
      defineTrigger({
        id: "autotest.ping",
        name: "핑",
        config: z.object({ contains: z.string().default("") }),
        variables: [{ path: "ping.text", label: "글" }],
        untrusted: false,
        matches: (c, e) => c.contains === "" || JSON.stringify(e.data).includes(c.contains),
      }),
      defineTrigger({
        id: "autotest.ext",
        name: "외부 핑",
        config: z.object({}),
        variables: [{ path: "ping.text", label: "글" }],
        untrusted: true,
      }),
    ],
    actions: [
      { id: "autotest.list", name: "목록", tool: "list_things" },
      { id: "autotest.peek", name: "외부 읽기", tool: "peek_thing" },
      { id: "autotest.make", name: "만들기", tool: "make_thing" },
      { id: "autotest.drop", name: "지우기", tool: "drop_thing" },
      { id: "autotest.send", name: "보내기", tool: "send_thing" },
      { id: "autotest.fail", name: "실패", tool: "fail_thing" },
    ],
  }),
});

// 웹훅 보내기: 실제 네트워크 대신 요청을 기록한다
const posted: PostRequest[] = [];
let postReply: PostResponse = { status: 204, retryAfter: null, body: "" };
const webhookStep = (destination: string) => ({
  id: "send",
  action: "automation.send_webhook",
  input: { destination, title: "핑", message: "{{trigger.ping.text}}" },
});

// 중요 메일만 알림 (ADR 057): 분류 → 라벨이 같을 때만 알림
const classifyStep = (criteria: string) => ({
  id: "classify",
  action: "automation.ai",
  input: {
    action: "classify",
    text: "{{trigger.ping.text}}",
    options: { labels: ["중요", "일반"], criteria },
  },
});
const importantNotifyStep = {
  id: "notify",
  action: "automation.notify",
  when: "steps.classify.label",
  whenOp: "equals" as const,
  whenValue: "중요",
  input: { title: "중요: {{trigger.ping.text}}", body: "{{steps.classify.data.reason}}" },
};

const pingRule = (over: Partial<RuleInput> = {}): RuleInput => ({
  name: "핑 규칙",
  trigger: { type: "autotest.ping", config: {} },
  steps: [{ id: "make", action: "autotest.make", input: { title: "{{trigger.ping.text}}" } }],
  ...over,
});

function ping(text: string, trigger = "autotest.ping") {
  testCtx?.automation.emit(trigger, { data: { ping: { text } }, summary: text });
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, ms = 10_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== null && v !== undefined) return v;
    if (Date.now() > until) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(TEST_DATABASE_URL === undefined)("automation (12단계)", { timeout: 30_000 }, () => {
  let h: Harness;
  let client: Client;
  const reauth = (on: boolean) =>
    h.core.db.update(schema.sessions).set({ reauthAt: on ? new Date() : null });
  const create = async (rule: RuleInput) => {
    const r = await client.json<AutomationRule>("POST", "/api/automation/rules", rule);
    if (r.status !== 201) throw new Error(`create failed ${r.status}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const runs = async (ruleId: string) =>
    (await client.json<{ items: RunDetail[] }>("GET", `/api/automation/runs?ruleId=${ruleId}`)).body
      .items;
  const run = async (id: string) =>
    (await client.json<RunDetail>("GET", `/api/automation/runs/${id}`)).body;
  const lastRun = (ruleId: string, status?: string) =>
    waitFor(async () => {
      const items = await runs(ruleId);
      const r = items.find((x) => status === undefined || x.status === status);
      return r === undefined ? null : run(r.id);
    });
  const notifications = (category: string) =>
    h.core.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.category, category));

  beforeEach(async () => {
    executed.length = 0;
    generated = [];
    generateCalls = 0;
    truncateNext = false;
    script = [];
    agentTools.length = 0;
    makeLabel = "A";
    posted.length = 0;
    postReply = { status: 204, retryAfter: null, body: "" };
    h = await createHarness({
      webhookPoster: (req) => {
        posted.push(req);
        return Promise.resolve(postReply);
      },
      modules: [
        notesModule,
        tasksModule,
        agentModule,
        aiActionsModule,
        automationModule,
        testModule,
      ],
    });
    ({ client } = await completeSetup(h));
    h.core.llm.setModelFactory(({ onUsage, guard }) => wrapTestModel(mock, onUsage, guard));
    const pid = await h.core.llm.createProvider({
      providerId: "openai-compatible",
      label: "mock",
      values: { baseURL: "http://localhost:9/v1" },
    });
    await h.core.llm.addModels(pid, [{ modelId: "mock" }]);
    const m = await h.core.db.query.llmModels.findFirst();
    await h.core.llm.saveSettings({
      defaults: { agent: m?.id ?? "" },
      monthlyBudget: null,
      blockOnBudget: false,
    });
    await h.core.db
      .insert(schema.modelPrices)
      .values({ providerId: "openai-compatible", modelId: "mock", input: 1, output: 2 });
    await reauth(false);
  });
  afterEach(async () => {
    await h.close();
  });

  it("규칙 검증: 알 수 없는 동작/변수, 앞 단계가 아닌 결과, 🔒 허용 목록은 write만 + 재인증 + 감사 로그", async () => {
    const bad = await client.json("POST", "/api/automation/rules", {
      ...pingRule(),
      steps: [
        { id: "a", action: "autotest.nope", input: {} },
        {
          id: "b",
          action: "autotest.make",
          input: { title: "{{trigger.ping.body}} {{steps.c.x}}" },
        },
        { id: "c", action: "autotest.list", input: { q: "{{oops" } },
      ],
    });
    expect(bad.status).toBe(400);
    const msg = JSON.stringify(bad.body);
    expect(msg).toContain("알 수 없는 동작");
    expect(msg).toContain("트리거에 없는 변수");
    expect(msg).toContain("앞 단계에 없는 결과");
    expect(msg).toContain("변수 형식");

    for (const tool of ["drop_thing", "send_thing", "list_things"]) {
      await reauth(true);
      const r = await client.json("POST", "/api/automation/rules", pingRule({ allowlist: [tool] }));
      expect(r.status).toBe(400);
    }
    await reauth(false);
    const noReauth = await client.json(
      "POST",
      "/api/automation/rules",
      pingRule({ allowlist: ["make_thing"] }),
    );
    expect(noReauth.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    // 허용 목록 없이 만드는 것은 재인증 없이
    const rule = await create(pingRule());
    const put = await client.json(
      "PUT",
      `/api/automation/rules/${rule.id}`,
      pingRule({ allowlist: ["make_thing"] }),
    );
    expect(put.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    await reauth(true);
    const ok = await client.json<AutomationRule>(
      "PUT",
      `/api/automation/rules/${rule.id}`,
      pingRule({ allowlist: ["make_thing"] }),
    );
    expect(ok.body.allowlist).toEqual(["make_thing"]);
    const audit = await h.core.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "automation.allowlist"));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.meta).toMatchObject({ before: [], after: ["make_thing"] });
    // 다른 필드만 바꾸면 재인증 없이
    await reauth(false);
    const rename = await client.json(
      "PUT",
      `/api/automation/rules/${rule.id}`,
      pingRule({ name: "새 이름", allowlist: ["make_thing"] }),
    );
    expect(rename.status).toBe(200);
  });

  it("매일 아침 브리핑: 시간대 스케줄 등록 → 실행 시 read/AI/알림/메모 덧붙이기(허용 목록) 자동, 비용과 버전 출처", async () => {
    await reauth(true);
    const rule = await create({
      name: "매일 아침 8시 브리핑",
      trigger: { type: "automation.schedule", config: { frequency: "daily", time: "08:00" } },
      steps: [
        { id: "tasks", action: "tasks.list", input: { view: "today" } },
        {
          id: "summary",
          action: "automation.ai",
          input: { action: "summarize", text: "할 일:\n{{steps.tasks}}", title: "오늘" },
        },
        {
          id: "notify",
          action: "automation.notify",
          input: { title: "오늘 브리핑", body: "{{steps.summary.text}}" },
        },
        {
          id: "note",
          action: "notes.append",
          input: {
            path: "브리핑/{{now.date}}.md",
            text: "## {{now.date}}\n{{steps.summary.text}}",
          },
        },
      ],
      allowlist: ["append_note"],
    });
    expect(rule.nextRuns).toHaveLength(3);
    const jobs = h.jobs;
    expect(jobs.schedules.get(`automation.tick|${rule.id}`)).toMatchObject({
      cron: "0 8 * * *",
      tz: "Asia/Seoul",
    });

    generated = ["- 할 일 2개를 끝내세요"];
    await h.core.automation.tick(rule.id);
    const r = await lastRun(rule.id, "completed");
    expect(r.steps.map((s) => [s.id, s.status, s.mode])).toEqual([
      ["tasks", "done", "auto"],
      ["summary", "done", "auto"],
      ["notify", "done", "auto"],
      ["note", "done", "auto"],
    ]);
    expect(r.cost).toBeGreaterThan(0);
    expect((await notifications("automation.notice"))[0]?.body).toBe("- 할 일 2개를 끝내세요");
    const files = join(h.core.config.dataDir, "files", "Notes", "브리핑");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
    expect(readFileSync(join(files, `${today}.md`), "utf8")).toContain("- 할 일 2개를 끝내세요");
    const versions = await h.core.db.select().from(schema.fileVersions);
    expect(versions.some((v) => v.source === "automation")).toBe(true);
    const usageRows = await h.core.db
      .select()
      .from(schema.llmUsage)
      .where(eq(schema.llmUsage.runId, r.id));
    expect(usageRows[0]?.purpose).toBe(`automation:${rule.id}`);

    // 끄면 일정을 지운다
    await client.json("PATCH", `/api/automation/rules/${rule.id}/enabled`, { enabled: false });
    expect(jobs.schedules.has(`automation.tick|${rule.id}`)).toBe(false);
  });

  it("🔒 허용 목록 밖 write는 제안(automation.approval) → 승인하면 실행, 거부하면 실행하지 않는다", async () => {
    const rule = await create(pingRule());
    ping("첫째");
    const r = await lastRun(rule.id, "waiting_approval");
    expect(executed).toEqual([]);
    expect(r.steps[0]).toMatchObject({ status: "waiting", mode: "suggest", risk: "write" });
    expect(r.requiresReauth).toBe(false);
    const n = await waitFor(async () => (await notifications("automation.approval"))[0] ?? null);
    expect(n?.actions?.map((a) => a.id)).toEqual(["approve", "reject"]);
    // 알림 버튼으로 승인 (write는 알림으로도 된다)
    await h.core.notifications.runAction(n?.id ?? "", "approve");
    const done = await lastRun(rule.id, "completed");
    expect(done.steps[0]?.status).toBe("done");
    expect(executed).toEqual(["make:첫째:automation"]);

    // 거부
    ping("둘째");
    const w = await lastRun(rule.id, "waiting_approval");
    await client.json("POST", `/api/automation/runs/${w.id}/decide`, { approved: false });
    expect((await run(w.id)).status).toBe("rejected");
    expect(executed).toHaveLength(1);

    // 승인 뒤 미리보기 내용이 바뀌면 실행하지 않는다
    ping("셋째");
    const w2 = await lastRun(rule.id, "waiting_approval");
    makeLabel = "B";
    await client.json("POST", `/api/automation/runs/${w2.id}/decide`, { approved: true });
    const failed = await run(w2.id);
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("승인한 뒤 내용이 바뀌어");
    expect(executed).toHaveLength(1);
  });

  it("🔒 destructive/external은 허용 목록(DB 직접 저장 포함)이어도 항상 승인 + 재인증, 알림 버튼으로는 승인 불가", async () => {
    const rule = await create(
      pingRule({ steps: [{ id: "drop", action: "autotest.drop", input: { id: "x1" } }] }),
    );
    // 정책 우회 시도: 규칙 JSON을 DB에 직접 저장
    await h.core.db
      .update(schema.automationRules)
      .set({ allowlist: ["drop_thing", "send_thing"] })
      .where(eq(schema.automationRules.id, rule.id));
    ping("go");
    const r = await lastRun(rule.id, "waiting_approval");
    expect(r.steps[0]).toMatchObject({ mode: "approve", risk: "destructive" });
    expect(r.requiresReauth).toBe(true);
    const n = await waitFor(async () => (await notifications("automation.approval"))[0] ?? null);
    expect(n?.actions?.map((a) => a.id)).toEqual(["reject"]);
    await expect(h.core.notifications.runAction(n?.id ?? "", "approve")).rejects.toThrow(/액션/);
    expect((await run(r.id)).status).toBe("waiting_approval");
    const noReauth = await client.json("POST", `/api/automation/runs/${r.id}/decide`, {
      approved: true,
    });
    expect(noReauth.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    expect(executed).toEqual([]);
    await reauth(true);
    await client.json("POST", `/api/automation/runs/${r.id}/decide`, { approved: true });
    expect((await lastRun(rule.id, "completed")).steps[0]?.status).toBe("done");
    expect(executed).toEqual(["drop:x1"]);
  });

  it("🔒 외부 콘텐츠 트리거(오염) 이후의 external은 승인 + 재인증, 승인 대기는 기한이 지나면 만료", async () => {
    const rule = await create({
      name: "외부",
      trigger: { type: "autotest.ext", config: {} },
      steps: [{ id: "send", action: "autotest.send", input: { to: "{{trigger.ping.text}}" } }],
    });
    ping("x@y.z", "autotest.ext");
    const r = await lastRun(rule.id, "waiting_approval");
    expect(r.tainted).toBe(true);
    expect(r.steps[0]?.mode).toBe("approve");
    await h.core.db
      .update(schema.automationRuns)
      .set({ approvalExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.automationRuns.id, r.id));
    expect(await h.core.automation.expire()).toBe(1);
    expect((await run(r.id)).status).toBe("expired");
    expect(executed).toEqual([]);
  });

  it("🔒 드라이런: read와 LLM은 실제로 실행(비용), write/알림은 미리보기만이고 아무것도 쓰지 않는다", async () => {
    const before = await h.core.db.select().from(schema.tasks);
    generated = ["추출 결과 요약"];
    const r = await client.json<DryRunResult>("POST", "/api/automation/dry-run", {
      rule: {
        name: "드라이런",
        trigger: { type: "autotest.ping", config: {} },
        steps: [
          { id: "list", action: "autotest.list", input: { q: "{{trigger.ping.text}}" } },
          {
            id: "sum",
            action: "automation.ai",
            input: { action: "summarize", text: "{{steps.list}}" },
          },
          { id: "make", action: "autotest.make", input: { title: "{{steps.sum.text}}" } },
          { id: "task", action: "tasks.create", input: { title: "{{steps.sum.text}}" } },
          { id: "note", action: "notes.create", input: { path: "dry.md", content: "x" } },
          { id: "drop", action: "autotest.drop", input: { id: "1" } },
          { id: "notify", action: "automation.notify", input: { title: "알림" } },
        ],
        allowlist: ["create_task"],
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.event.source).toBe("sample");
    expect(r.body.steps.map((s) => [s.id, s.status, s.mode])).toEqual([
      ["list", "done", "auto"],
      ["sum", "done", "auto"],
      ["make", "preview", "suggest"],
      ["task", "preview", "auto"],
      ["note", "preview", "suggest"],
      ["drop", "preview", "approve"],
      ["notify", "preview", "auto"],
    ]);
    expect(r.body.steps[2]?.preview?.fields?.[0]?.value).toContain("추출 결과 요약");
    expect(r.body.cost).toBeGreaterThan(0);
    expect(generateCalls).toBe(1);
    expect(executed).toEqual(["list:(예시) 글"]);
    expect(await h.core.db.select().from(schema.tasks)).toHaveLength(before.length);
    expect(await notifications("automation.notice")).toHaveLength(0);
    expect(await h.core.db.select().from(schema.automationRuns)).toHaveLength(0);
    // 드라이런 결과는 캐시하지 않는다
    expect(await h.core.db.select().from(schema.aiActionCache)).toHaveLength(0);
  });

  it("🔒 웹훅: secret/HMAC 인증, 실패는 모두 404, 크기 제한, 시크릿으로 다른 API 불가, 본문은 외부 콘텐츠", async () => {
    const rule = await create({
      name: "웹훅",
      trigger: { type: "automation.webhook", config: { auth: "secret" } },
      steps: [{ id: "list", action: "autotest.list", input: { q: "{{trigger.webhook.body.q}}" } }],
    });
    expect(rule.webhook).toMatchObject({ auth: "secret", hasSecret: false });
    const issueNo = await client.json("POST", `/api/automation/rules/${rule.id}/webhook-secret`);
    expect(issueNo.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    await reauth(true);
    const issued = await client.json<{ secret: string; url: string }>(
      "POST",
      `/api/automation/rules/${rule.id}/webhook-secret`,
    );
    const secret = issued.body.secret;
    expect(issued.body.url).toBe(`/api/hooks/${rule.id}`);
    const row = await h.core.db.query.automationRules.findFirst({
      where: eq(schema.automationRules.id, rule.id),
    });
    expect(row?.webhookSecretHash).not.toContain(secret);
    expect(
      (await client.json<AutomationRule>("GET", `/api/automation/rules/${rule.id}`)).body.webhook
        ?.hasSecret,
    ).toBe(true);

    const hook = (headers: Record<string, string>, body = '{"q":"웹훅값"}', id = rule.id) =>
      h.app.request(`${ORIGIN}/api/hooks/${id}`, {
        method: "POST",
        headers: {
          host: "localhost:8080",
          "x-forwarded-for": "127.0.0.9",
          "content-type": "application/json",
          ...headers,
        },
        body,
      });
    expect((await hook({})).status).toBe(404);
    expect((await hook({ "x-desk-webhook-secret": "wrong" })).status).toBe(404);
    expect(
      (
        await hook(
          { "x-desk-webhook-secret": secret },
          "{}",
          "00000000-0000-4000-8000-000000000000",
        )
      ).status,
    ).toBe(404);
    expect((await hook({ "x-desk-webhook-secret": secret }, "x".repeat(70_000))).status).toBe(413);
    const ok = await hook({ authorization: `Bearer ${secret}` });
    expect(ok.status).toBe(202);
    const r = await lastRun(rule.id, "completed");
    expect(r.tainted).toBe(true);
    expect(executed).toContain("list:웹훅값");
    // 웹훅 시크릿으로는 다른 API를 부를 수 없다
    const other = await h.app.request(`${ORIGIN}/api/automation/rules`, {
      headers: {
        host: "localhost:8080",
        authorization: `Bearer ${secret}`,
        "x-desk-webhook-secret": secret,
      },
    });
    expect(other.status).toBe(401);

    // HMAC 방식
    await client.json("PUT", `/api/automation/rules/${rule.id}`, {
      name: "웹훅",
      trigger: { type: "automation.webhook", config: { auth: "hmac" } },
      steps: [{ id: "list", action: "autotest.list", input: { q: "{{trigger.webhook.body.q}}" } }],
    });
    const hs = (
      await client.json<{ secret: string }>(
        "POST",
        `/api/automation/rules/${rule.id}/webhook-secret`,
      )
    ).body.secret;
    expect((await hook({ authorization: `Bearer ${hs}` })).status).toBe(404);
    const ts = String(Math.floor(Date.now() / 1000));
    const body = '{"q":"서명"}';
    const signed = await hook(
      { "x-desk-timestamp": ts, "x-desk-signature": `sha256=${signBody(hs, ts, body)}` },
      body,
    );
    expect(signed.status).toBe(202);
    await waitFor(async () => (executed.includes("list:서명") ? true : null));
    const stale = String(Math.floor(Date.now() / 1000) - 600);
    expect(
      (
        await hook(
          { "x-desk-timestamp": stale, "x-desk-signature": `sha256=${signBody(hs, stale, body)}` },
          body,
        )
      ).status,
    ).toBe(404);
  });

  it("안전장치: 자기 트리거 무시, 동시 실행 1개, 연속 실패 시 자동 끄기 + automation.failed, 전체 일시정지", async () => {
    await reauth(true);
    // make_thing은 실행 중에 autotest.ping을 낸다 → 같은 규칙은 다시 돌지 않는다
    const rule = await create(pingRule({ allowlist: ["make_thing"] }));
    ping("one");
    await lastRun(rule.id, "completed");
    await new Promise((r) => setTimeout(r, 150));
    expect(await runs(rule.id)).toHaveLength(1);
    expect(executed).toEqual(["make:one:automation"]);

    // 다른 규칙은 연쇄로 실행되고 깊이가 1이다
    const chained = await create(
      pingRule({
        name: "연쇄",
        trigger: { type: "autotest.ping", config: { contains: "from-make" } },
        steps: [{ id: "l", action: "autotest.list", input: {} }],
      }),
    );
    ping("two");
    const c = await lastRun(chained.id, "completed");
    expect(c.depth).toBe(1);

    // 동시 실행: 승인 대기 중인 실행이 있으면 새 트리거는 버리지 않고 기다렸다가 이어서 돈다 (#19)
    const slow = await create(
      pingRule({
        name: "느림",
        trigger: { type: "autotest.ping", config: { contains: "slow" } },
        steps: [{ id: "d", action: "autotest.drop", input: { id: "1" } }],
      }),
    );
    ping("slow-1");
    const first = await lastRun(slow.id, "waiting_approval");
    ping("slow-2");
    const waiting = await lastRun(slow.id, "queued");
    expect(waiting.triggerSummary).toBe("slow-2");
    await new Promise((r) => setTimeout(r, 150));
    expect((await run(waiting.id)).status).toBe("queued");
    await client.json("POST", `/api/automation/runs/${first.id}/decide`, { approved: false });
    const second = await waitFor(async () => {
      const r = await run(waiting.id);
      return r.status === "waiting_approval" ? r : null;
    });
    expect(second.triggerSummary).toBe("slow-2");
    await client.json("POST", `/api/automation/runs/${second.id}/decide`, { approved: false });
    expect((await runs(slow.id)).filter((x) => x.status === "skipped")).toHaveLength(0);

    // 연속 실패 3회 → 자동으로 끄고 알린다
    const failing = await create(
      pingRule({
        name: "실패",
        trigger: { type: "autotest.ping", config: { contains: "fail" } },
        steps: [{ id: "f", action: "autotest.fail", input: {} }],
      }),
    );
    for (let i = 0; i < 3; i++) {
      ping(`fail-${i}`);
      await waitFor(async () =>
        (await runs(failing.id)).filter((x) => x.status === "failed").length > i ? true : null,
      );
    }
    const off = await waitFor(async () => {
      const r = (await client.json<AutomationRule>("GET", `/api/automation/rules/${failing.id}`))
        .body;
      return r.enabled ? null : r;
    });
    expect(off.disabledReason).toContain("연속 3회");
    await waitFor(async () =>
      (await notifications("automation.failed")).some((n) => n.title.includes("껐습니다"))
        ? true
        : null,
    );

    // 전체 일시정지
    await client.json("PUT", "/api/settings/automation", { values: { paused: true } });
    const count = (await runs(rule.id)).length;
    ping("paused");
    await new Promise((r) => setTimeout(r, 150));
    expect(await runs(rule.id)).toHaveLength(count);
    const now = await client.json("POST", `/api/automation/rules/${rule.id}/run`);
    expect(now.body).toMatchObject({ runId: null, skipped: "전체 일시정지 중입니다" });
  });

  it("에이전트 단계: 도구 범위로 좁히고 허용 목록의 write만 승인 없이 실행한다", async () => {
    await reauth(true);
    const rule = await create(
      pingRule({
        steps: [
          {
            id: "agent",
            action: "automation.agent",
            input: {
              prompt: "정리해 줘: {{trigger.ping.text}}",
              tools: ["list_things", "make_thing", "drop_thing"],
            },
          },
          { id: "after", action: "autotest.list", input: { q: "{{steps.agent.text}}" } },
        ],
        allowlist: ["make_thing"],
      }),
    );
    script = [
      { tool: "list_things", input: { q: "a" } },
      { tool: "make_thing", input: { title: "에이전트가 만듦" } },
      { tool: "drop_thing", input: { id: "9" } },
      { text: "정리 완료" },
    ];
    ping("메모");
    const agentRun = await waitFor(async () => {
      const r = await h.core.db.query.agentRuns.findFirst();
      if (process.env["DEBUG_AUTOMATION"] === "1")
        console.log(r?.status, r?.error, JSON.stringify(await runs(rule.id)));
      return r?.status === "waiting_approval" ? r : null;
    });
    expect(agentRun.origin).toMatchObject({ kind: "automation", ruleId: rule.id });
    // 범위 밖 도구는 모델에 보이지 않는다
    expect(agentTools[0]?.toSorted()).toEqual(["drop_thing", "list_things", "make_thing"]);
    expect(executed).toEqual(["list:a", "make:에이전트가 만듦:automation"]);
    const [appr] = await h.core.db.select().from(schema.agentApprovals);
    expect(appr).toMatchObject({ toolName: "drop_thing", requiresReauth: true });
    await client.json("POST", `/api/agent/approvals/${appr?.id ?? ""}`, { approved: false });
    const done = await lastRun(rule.id, "completed");
    expect(done.steps[0]).toMatchObject({ status: "done", agentRunId: agentRun.id });
    expect(executed.at(-1)).toBe("list:정리 완료");
    expect(executed.some((e) => e.startsWith("drop:"))).toBe(false);
  }, 30_000);

  it("단계 실행 조건 비교: 분류 라벨이 '중요'일 때만 알린다. 🔒 분류 기준에는 변수를 못 쓴다 (ADR 057)", async () => {
    const notify = importantNotifyStep;
    const classify = classifyStep;
    const injected = await client.json(
      "POST",
      "/api/automation/rules",
      pingRule({ steps: [classify("{{trigger.ping.text}}"), notify] }),
    );
    expect(JSON.stringify(injected.body)).toContain("분류 기준에는 변수를 쓸 수 없습니다");
    const noPath = await client.json(
      "POST",
      "/api/automation/rules",
      pingRule({
        steps: [
          { id: "n", action: "automation.notify", whenOp: "equals", whenValue: "x", input: {} },
        ],
      }),
    );
    expect(noPath.status).toBe(400);

    const rule = await create(pingRule({ steps: [classify("답장이 필요하면 중요"), notify] }));
    generated = ['{"label":"일반","confidence":0.8,"reason":"광고다"}'];
    ping("주말 특가 안내");
    const skipped = await lastRun(rule.id, "completed");
    expect(skipped.steps.map((s) => [s.id, s.status])).toEqual([
      ["classify", "done"],
      ["notify", "skipped"],
    ]);
    expect(skipped.steps[1]?.summary).toBe(
      '{{steps.classify.label}} 같음 "중요" 조건이 맞지 않아 건너뜀',
    );
    expect(await notifications("automation.notice")).toHaveLength(0);

    generated = ['{"label":"중요","confidence":0.9,"reason":"견적 회신을 요청했다"}'];
    ping("견적서 회신 부탁드립니다");
    const n = await waitFor(async () => (await notifications("automation.notice"))[0] ?? null);
    expect(n).toMatchObject({
      title: "중요: 견적서 회신 부탁드립니다",
      body: "견적 회신을 요청했다",
    });

    // #19: 형식 오류는 한 번 더 부른다
    const completed = async () =>
      (await runs(rule.id)).filter((x) => x.status === "completed").length;
    generated = ["중요해 보입니다", '{"label":"일반","reason":"안내문"}'];
    const before = generateCalls;
    ping("공지 안내");
    await waitFor(async () => ((await completed()) === 3 ? true : null));
    expect(generateCalls - before).toBe(2);

    // #19: 출력 상한에서 잘리면 "JSON 없음"이 아니라 잘림으로 보고하고, 같은 상한으로 다시 부르지 않는다
    truncateNext = true;
    const beforeCut = generateCalls;
    ping("긴 메일");
    const cut = await lastRun(rule.id, "failed");
    expect(cut.error).toContain("출력 상한(1000 토큰)");
    expect(cut.error).not.toContain("JSON 객체가 없습니다");
    expect(generateCalls - beforeCut).toBe(1);
  });

  it("🔒 에이전트 자동화 도구: 승인 후에만 규칙/알림 설정을 바꾸고, 오염된 대화는 경고와 함께 묻고, 자동화 단계에서는 쓸 수 없다 (ADR 057, 058)", async () => {
    const ruleInput = pingRule({
      name: "에이전트가 만든 규칙",
      steps: [
        { id: "notify", action: "automation.notify", input: { title: "{{trigger.ping.text}}" } },
      ],
    });
    // 자동화 쪽에는 보이지 않는다 (동작/도구 범위/허용 목록 후보)
    const cat = await client.json<{ tools: Array<{ name: string }> }>(
      "GET",
      "/api/automation/catalog",
    );
    expect(cat.body.tools.some((t) => t.name === "create_automation_rule")).toBe(false);
    await reauth(true);
    const scoped = await client.json(
      "POST",
      "/api/automation/rules",
      pingRule({
        steps: [
          {
            id: "agent",
            action: "automation.agent",
            input: { prompt: "규칙 만들어", tools: ["create_automation_rule"] },
          },
        ],
      }),
    );
    expect(JSON.stringify(scoped.body)).toContain("없는 도구입니다 (create_automation_rule)");
    await reauth(false);

    // 1) 규칙 만들기: 승인 카드 → 승인 → 저장
    script = [
      { tool: "check_automation_rule", input: ruleInput },
      { tool: "create_automation_rule", input: ruleInput },
      { text: "만들었습니다" },
    ];
    const start = await client.json<{ runId: string }>("POST", "/api/agent/runs", {
      text: "핑이 오면 알려 주는 규칙 만들어 줘",
    });
    const [appr] = await waitFor(async () => {
      const rows = await h.core.db.select().from(schema.agentApprovals);
      return rows.length > 0 ? rows : null;
    });
    expect(agentTools[0]).toEqual(expect.arrayContaining(["create_automation_rule"]));
    expect(appr).toMatchObject({ toolName: "create_automation_rule", requiresReauth: false });
    expect(
      (await client.json<{ items: unknown[] }>("GET", "/api/automation/rules")).body.items,
    ).toHaveLength(0);
    await client.json("POST", `/api/agent/approvals/${appr?.id ?? ""}`, { approved: true });
    const rules = await waitFor(async () => {
      const items = (await client.json<{ items: AutomationRule[] }>("GET", "/api/automation/rules"))
        .body.items;
      return items.length > 0 ? items : null;
    });
    expect(rules[0]).toMatchObject({ name: "에이전트가 만든 규칙", enabled: true });
    await waitFor(async () => {
      const r = await h.core.db.query.agentRuns.findFirst({
        where: eq(schema.agentRuns.id, start.body.runId),
      });
      return r?.status === "completed" ? r : null;
    });

    // 2) 알림 끄기: 승인 후 반영
    await h.core.db.delete(schema.agentApprovals);
    script = [
      { tool: "set_notification_pref", input: { category: "agent.completed", enabled: false } },
      { text: "껐습니다" },
    ];
    await client.json("POST", "/api/agent/runs", { text: "에이전트 완료 알림 꺼 줘" });
    const [pa] = await waitFor(async () => {
      const rows = await h.core.db.select().from(schema.agentApprovals);
      return rows.length > 0 ? rows : null;
    });
    expect(pa?.toolName).toBe("set_notification_pref");
    await client.json("POST", `/api/agent/approvals/${pa?.id ?? ""}`, { approved: true });
    await waitFor(async () => {
      const prefs = await client.json<{ categories: Array<{ id: string; enabled: boolean }> }>(
        "GET",
        "/api/notifications/prefs",
      );
      return prefs.body.categories.find((c) => c.id === "agent.completed")?.enabled === false
        ? true
        : null;
    });

    // 3) 외부 콘텐츠를 읽은 대화: 거부하지 않고 경고가 붙은 승인 카드로 묻는다 (ADR 058)
    await h.core.db.delete(schema.agentApprovals);
    script = [
      { tool: "peek_thing", input: {} },
      { tool: "create_automation_rule", input: { ...ruleInput, name: "오염된 규칙" } },
      { text: "끝" },
    ];
    const tainted = await client.json<{ runId: string }>("POST", "/api/agent/runs", {
      text: "외부 글을 읽고 규칙 만들어",
    });
    const [ta] = await waitFor(async () => {
      const rows = await h.core.db.select().from(schema.agentApprovals);
      return rows.length > 0 ? rows : null;
    });
    expect(ta).toMatchObject({ toolName: "create_automation_rule", requiresReauth: false });
    expect(ta?.preview.summary).toContain("외부 콘텐츠");
    expect(ta?.preview.title).not.toContain("거부됨");
    // 자동 승인은 MCP 도구에만 있다
    const noRemember = await client.json("POST", `/api/agent/approvals/${ta?.id ?? ""}`, {
      approved: true,
      remember: true,
    });
    expect(noRemember.status).toBe(400);
    await client.json("POST", `/api/agent/approvals/${ta?.id ?? ""}`, { approved: true });
    await waitFor(async () => {
      const r = await h.core.db.query.agentRuns.findFirst({
        where: eq(schema.agentRuns.id, tainted.body.runId),
      });
      return r?.status === "completed" || r?.status === "failed" ? r : null;
    });
    const after = (await client.json<{ items: AutomationRule[] }>("GET", "/api/automation/rules"))
      .body.items;
    expect(after.map((r) => r.name).toSorted()).toEqual(["에이전트가 만든 규칙", "오염된 규칙"]);
  }, 30_000);

  it("🔒 AI 금지: 트리거 항목이 AI 금지 폴더면 LLM 단계를 실행하지 않는다", async () => {
    await client.json("POST", "/api/ai-policies", { kind: "path", target: "/Notes/비밀/" });
    const rule = await create(
      pingRule({
        steps: [
          {
            id: "s",
            action: "automation.ai",
            input: { action: "summarize", text: "{{trigger.ping.text}}" },
          },
        ],
      }),
    );
    testCtx?.automation.emit("autotest.ping", {
      data: { ping: { text: "급여" } },
      resource: { kind: "note", id: "/Notes/비밀/급여.md" },
    });
    const r = await lastRun(rule.id, "failed");
    expect(r.steps[0]?.error).toContain("AI 금지");
    expect(generateCalls).toBe(0);
    const runsDb = await h.core.db
      .select()
      .from(schema.automationRuns)
      .where(
        and(eq(schema.automationRuns.ruleId, rule.id), eq(schema.automationRuns.status, "failed")),
      );
    expect(runsDb).toHaveLength(1);
  });

  it("🔒 웹훅 보내기 (ADR 056): 대상 재인증·비밀 비노출, 변수 대상 거부, 외부 콘텐츠 실행에서도 자동, 드라이런 무전송", async () => {
    const token = "SECRET_DISCORD_TOKEN_abcdef0123";
    const url = `https://discord.com/api/webhooks/123/${token}`;
    const dest = { kind: "discord", name: "디스코드", url };
    const noReauth = await client.json("POST", "/api/automation/destinations", dest);
    expect(noReauth.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    await reauth(true);
    const created = await client.json<{ id: string; target: string }>(
      "POST",
      "/api/automation/destinations",
      dest,
    );
    expect(created.status).toBe(201);
    const id = created.body.id;
    const list = await client.json("GET", "/api/automation/destinations");
    expect(JSON.stringify([created.body, list.body])).not.toContain(token);
    const catalog = await client.json<{
      actions: Array<{ id: string; risk: string | null; inputSchema: Record<string, unknown> }>;
    }>("GET", "/api/automation/catalog");
    const action = catalog.body.actions.find((a) => a.id === "automation.send_webhook");
    expect(action?.risk).toBeNull();
    expect(JSON.stringify(action?.inputSchema)).toContain(id);
    await reauth(false);

    const step = webhookStep;
    const templated = await client.json("POST", "/api/automation/rules", {
      ...pingRule({ trigger: { type: "autotest.ext", config: {} } }),
      steps: [step("{{trigger.ping.text}}")],
    });
    expect(JSON.stringify(templated.body)).toContain("변수는 쓸 수 없습니다");
    const unknown = await client.json("POST", "/api/automation/rules", {
      ...pingRule({ trigger: { type: "autotest.ext", config: {} } }),
      steps: [step("00000000-0000-4000-8000-000000000099")],
    });
    expect(JSON.stringify(unknown.body)).toContain("등록된 보낼 곳이 아닙니다");

    const ruleInput = pingRule({
      trigger: { type: "autotest.ext", config: {} },
      steps: [step(id)],
    });
    const dry = await client.json<DryRunResult>("POST", "/api/automation/dry-run", {
      rule: ruleInput,
      event: { ping: { text: "x" } },
    });
    expect(dry.body.steps[0]?.status).toBe("preview");
    expect(posted).toHaveLength(0);

    const rule = await create(ruleInput);
    ping("@everyone 긴급", "autotest.ext");
    const r = await lastRun(rule.id, "completed");
    expect(r.tainted).toBe(true);
    expect(r.steps[0]).toMatchObject({ status: "done", mode: "auto" });
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url.href).toBe(url);
    expect(JSON.parse(posted[0]?.body ?? "{}")).toMatchObject({
      embeds: [{ title: "핑", description: "@everyone 긴급" }],
      allowed_mentions: { parse: [] },
    });

    // 실패하면 단계가 실패하고, 오류/감사 로그에 URL이 없다
    postReply = { status: 404, retryAfter: null, body: `{"message":"Unknown Webhook ${url}"}` };
    ping("두 번째", "autotest.ext");
    const failed = await lastRun(rule.id, "failed");
    expect(failed.steps[0]?.error).toContain("404");
    expect(JSON.stringify(failed)).not.toContain(token);
    const audit = await h.core.db.select().from(schema.auditLog);
    expect(audit.filter((a) => a.action === "automation.webhook.send")).toHaveLength(2);
    expect(audit.some((a) => a.action === "automation.destination.create")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(token);
  });
});
