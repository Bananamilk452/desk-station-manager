import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq, schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import {
  convertArrayToReadableStream,
  MockLanguageModelV4,
  wrapTestModel,
} from "@desk/llm/testing";
import { serverModule as aiActionsModule } from "@desk/module-ai-actions/server";
import { serverModule as notesModule } from "@desk/module-notes/server";
import { serverModule as tasksModule } from "@desk/module-tasks/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completeSetup, createHarness, type Client, type Harness } from "../test/harness.ts";

// 10단계 통합 테스트: AI 액션 실행(T10.15~T10.17), AI 금지 폴더(T10.18), 적용 전 쓰기 없음(T10.21) 🔒

const usage = {
  inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 8, text: 8, reasoning: 0 },
};

let generated: string[] = [];
const prompts: string[] = [];
let streamCalls = 0;
let generateCalls = 0;
const mock = new MockLanguageModelV4({
  doStream: (o) => {
    streamCalls++;
    prompts.push(JSON.stringify(o.prompt));
    return Promise.resolve({
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "- 12월 회의: " },
        { type: "text-delta", id: "t", delta: "검색 일정 확정" },
        { type: "text-end", id: "t" },
        { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
      ]),
    });
  },
  doGenerate: (o) => {
    generateCalls++;
    prompts.push(JSON.stringify(o.prompt));
    return Promise.resolve({
      content: [{ type: "text", text: generated.shift() ?? "{}" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    });
  },
});

const note = (path: string) => ({ kind: "note", id: path });

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(text: string): SseEvent[] {
  return text
    .split(/\n\n+/)
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return event === undefined || data === undefined
        ? null
        : { event, data: JSON.parse(data) as Record<string, unknown> };
    })
    .filter((x): x is SseEvent => x !== null);
}

describe.skipIf(TEST_DATABASE_URL === undefined)("AI actions + AI policy", () => {
  let h: Harness;
  let client: Client;
  let files: string;

  const run = async (body: unknown) => {
    const res = await client.req("POST", "/api/ai-actions/run", body);
    return { status: res.status, text: await res.text() };
  };
  const events = async (body: unknown) => {
    const r = await run(body);
    if (r.status !== 200) throw new Error(`run failed (${r.status}): ${r.text}`);
    return parseSse(r.text);
  };

  beforeEach(async () => {
    h = await createHarness({ modules: [notesModule, tasksModule, aiActionsModule] });
    ({ client } = await completeSetup(h));
    streamCalls = 0;
    generateCalls = 0;
    generated = [];
    prompts.length = 0;
    h.core.llm.setModelFactory(({ onUsage, guard }) => wrapTestModel(mock, onUsage, guard));
    const pid = await h.core.llm.createProvider({
      providerId: "openai-compatible",
      label: "mock",
      values: { baseURL: "http://localhost:9/v1" },
    });
    await h.core.llm.addModels(pid, [{ modelId: "mock" }]);
    const m = await h.core.db.query.llmModels.findFirst({
      where: eq(schema.llmModels.providerRef, pid),
    });
    await h.core.llm.saveSettings({
      defaults: { agent: m?.id ?? "" },
      monthlyBudget: null,
      blockOnBudget: false,
    });
    files = join(h.core.config.dataDir, "files");
    mkdirSync(join(files, "Notes", "비밀"), { recursive: true });
    writeFileSync(join(files, "Notes", "회의.md"), "# 회의\n\n검색 일정을 12월 20일로 정했다.\n");
    writeFileSync(join(files, "Notes", "비밀", "급여.md"), "# 급여\n\n연봉 1억\n");
  });
  afterEach(async () => {
    await h.close();
  });

  it("요약: 서버가 내용을 읽어 스트리밍하고, 같은 입력은 캐시에서 준다 (T10.15, T10.17)", async () => {
    const first = await events({ actionId: "summarize", target: note("/Notes/회의.md") });
    expect(first[0]).toMatchObject({ event: "meta", data: { cached: false, title: "회의" } });
    expect(first.filter((e) => e.event === "delta").length).toBeGreaterThan(0);
    expect(first.find((e) => e.event === "result")?.data).toEqual({
      kind: "text",
      text: "- 12월 회의: 검색 일정 확정",
    });
    // 🔒 입력은 <untrusted_content>로 감싸져 있다
    expect(prompts[0]).toContain("untrusted_content");
    expect(prompts[0]).toContain("검색 일정을 12월 20일로");

    const second = await events({ actionId: "summarize", target: note("/Notes/회의.md") });
    expect(second[0]?.data["cached"]).toBe(true);
    expect(second.find((e) => e.event === "result")?.data["text"]).toBe(
      "- 12월 회의: 검색 일정 확정",
    );
    expect(streamCalls).toBe(1);

    // 옵션이 다르거나 다시 생성하면 새로 부른다
    await events({
      actionId: "summarize",
      target: note("/Notes/회의.md"),
      options: { length: "long" },
    });
    await events({ actionId: "summarize", target: note("/Notes/회의.md"), regenerate: true });
    expect(streamCalls).toBe(3);

    // 사용량은 ai_action:<id> 용도로 남는다
    const rows = await h.core.db.select().from(schema.llmUsage);
    expect(rows.map((r) => r.purpose)).toContain("ai_action:summarize");

    // 내용이 바뀌면 캐시 키가 달라진다
    writeFileSync(join(files, "Notes", "회의.md"), "# 회의\n\n바뀐 내용\n");
    expect(
      (await events({ actionId: "summarize", target: note("/Notes/회의.md") }))[0]?.data["cached"],
    ).toBe(false);

    // 전체 비우기
    const cleared = await client.json<{ deleted: number }>("DELETE", "/api/ai-actions/cache");
    expect(cleared.body.deleted).toBeGreaterThan(0);
  });

  it("구조화 결과는 zod로 검증하고, 형식이 틀리면 한 번 더 요청한다 (T10.16)", async () => {
    generated = [
      "할 일을 찾았습니다: 없음",
      '```json\n{"items":[{"type":"task","title":"자료 정리","due":"2026-12-19"},{"type":"event","title":"검색 회의","start":"2026-12-20T14:00"}]}\n```',
    ];
    const ev = await events({ actionId: "extract", target: note("/Notes/회의.md") });
    expect(ev.find((e) => e.event === "result")?.data).toEqual({
      kind: "extract",
      data: {
        items: [
          { type: "task", title: "자료 정리", due: "2026-12-19" },
          { type: "event", title: "검색 회의", start: "2026-12-20T14:00" },
        ],
      },
    });
    expect(generateCalls).toBe(2);

    // 분류: 목록 밖 라벨은 받지 않는다
    generated = ['{"label":"없는라벨"}', '{"label":"없는라벨"}'];
    const bad = await events({ actionId: "classify", target: note("/Notes/회의.md") });
    expect(bad.find((e) => e.event === "error")?.data["message"]).toContain("형식");
    generated = ['{"label":"업무","confidence":0.9}'];
    const ok = await events({
      actionId: "classify",
      target: note("/Notes/회의.md"),
      regenerate: true,
    });
    expect(ok.find((e) => e.event === "result")?.data).toMatchObject({
      kind: "classify",
      data: { label: "업무" },
    });
  });

  it("🔒 run API는 어떤 쓰기도 하지 않는다: 메모/할 일/파일이 그대로다 (T10.21)", async () => {
    const before = readFileSync(join(files, "Notes", "회의.md"), "utf8");
    generated = ['{"items":[{"type":"task","title":"자료 정리"}]}'];
    await events({ actionId: "extract", target: note("/Notes/회의.md") });
    await events({ actionId: "proofread", target: note("/Notes/회의.md") });
    await events({
      actionId: "translate",
      target: note("/Notes/회의.md"),
      options: { target: "en" },
    });
    expect(readFileSync(join(files, "Notes", "회의.md"), "utf8")).toBe(before);
    const [t] = await h.core.db.select({ n: count() }).from(schema.tasks);
    expect(t?.n).toBe(0);
    const [l] = await h.core.db.select({ n: count() }).from(schema.taskLinks);
    expect(l?.n).toBe(0);
    // 감사 로그에도 쓰기 동작이 없다
    const audit = await h.core.db.select().from(schema.auditLog);
    expect(audit.filter((a) => /^(notes|tasks|mail)\./.test(a.action))).toEqual([]);
  });

  it("🔒 AI 금지 폴더: 실행 거부, 에이전트 읽기 도구는 금지 표시, 해제는 재인증 (T10.18)", async () => {
    const add = await client.json<{ id: string; target: string }>("POST", "/api/ai-policies", {
      kind: "path",
      target: "/Notes/비밀/",
    });
    expect(add.status).toBe(200);
    expect(add.body.target).toBe("/Notes/비밀");

    const r = await run({ actionId: "summarize", target: note("/Notes/비밀/급여.md") });
    expect(r.status).toBe(403);
    expect(r.text).not.toContain("연봉");
    expect(streamCalls).toBe(0);
    // 다른 표기로 우회할 수 없다
    expect(
      (await run({ actionId: "summarize", target: note("/Notes//비밀/급여.md") })).status,
    ).toBe(403);

    const check = await client.json<{ results: Array<{ allowed: boolean }> }>(
      "POST",
      "/api/ai-policies/check",
      { refs: [note("/Notes/비밀/급여.md"), note("/Notes/회의.md")] },
    );
    expect(check.body.results.map((x) => x.allowed)).toEqual([false, true]);

    const readNote = h.core.modules.agentTools().find((t) => t.name === "read_note");
    const out = (await readNote?.execute(
      { path: "비밀/급여.md" },
      { signal: new AbortController().signal },
    )) as Record<string, unknown>;
    expect(out["aiBlocked"]).toBe(true);
    expect(JSON.stringify(out)).not.toContain("연봉");
    const okNote = (await readNote?.execute(
      { path: "회의.md" },
      { signal: new AbortController().signal },
    )) as Record<string, unknown>;
    expect(okNote["content"]).toContain("검색 일정");

    // 해제는 재인증이 필요하다
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    expect((await client.json("DELETE", `/api/ai-policies/${add.body.id}`)).status).toBe(403);
    await h.core.db.update(schema.sessions).set({ reauthAt: new Date() });
    expect((await client.json("DELETE", `/api/ai-policies/${add.body.id}`)).status).toBe(200);
    expect((await run({ actionId: "summarize", target: note("/Notes/비밀/급여.md") })).status).toBe(
      200,
    );
  });

  it("대상이 지워지면 캐시를 같이 지운다 (T10.17)", async () => {
    await events({ actionId: "summarize", target: note("/Notes/회의.md") });
    expect((await h.core.db.select().from(schema.aiActionCache)).length).toBe(1);
    rmSync(join(files, "Notes", "회의.md"));
    const r = await h.core.aiActions.sweep();
    expect(r.orphaned).toBe(1);
    expect((await h.core.db.select().from(schema.aiActionCache)).length).toBe(0);
    // removed 훅 (파일 감시자가 부른다)
    writeFileSync(join(files, "Notes", "회의.md"), "# 다시\n\n내용\n");
    await events({ actionId: "summarize", target: note("/Notes/회의.md") });
    await h.core.resources.removed([{ kind: "file", prefix: "/Notes" }]);
    expect((await h.core.db.select().from(schema.aiActionCache)).length).toBe(0);
  });

  it("입력 검증: 쓸 수 없는 대상/옵션, 없는 항목, 모델 없음", async () => {
    expect((await run({ actionId: "reply_draft", target: note("/Notes/회의.md") })).status).toBe(
      400,
    );
    expect(
      (
        await run({
          actionId: "translate",
          target: note("/Notes/회의.md"),
          options: { target: "xx" },
        })
      ).status,
    ).toBe(400);
    expect((await run({ actionId: "summarize", target: note("/Notes/없음.md") })).status).toBe(404);
    expect((await run({ actionId: "summarize", target: note("/../etc/passwd") })).status).toBe(404);
    await h.core.llm.saveSettings({ defaults: {}, monthlyBudget: null, blockOnBudget: false });
    const r = await run({ actionId: "summarize", target: note("/Notes/회의.md") });
    expect(r.text).toContain("LLM_NOT_CONFIGURED");
  });
});
