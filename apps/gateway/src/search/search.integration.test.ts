import { defineModule } from "@desk/module-sdk";
import {
  defineServerModule,
  type IndexDocInput,
  type ModuleContext,
} from "@desk/module-sdk/server";
import type { EngineHit, IndexDoc, IndexSource, SearchEngine } from "@desk/search";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { completeSetup, createHarness, type Client, type Harness } from "../test/harness.ts";

// 인덱서/검색 API 통합 테스트 (T5.6, T5.10, T5.15). 엔진은 메모리 가짜를 쓴다 (실제 Meilisearch는 packages/search).

const enabled = process.env["TEST_DATABASE_URL"] !== undefined;

class FakeEngine implements SearchEngine {
  readonly name = "fake";
  docs = new Map<string, IndexDoc>();
  indexCalls = 0;
  indexedIds: string[] = [];
  healthy = true;
  setup = () => Promise.resolve();
  index = (docs: IndexDoc[]) => {
    this.indexCalls++;
    for (const d of docs) {
      this.docs.set(d.id, d);
      this.indexedIds.push(d.id);
    }
    return Promise.resolve();
  };
  delete = (ids: string[]) => {
    for (const id of ids) this.docs.delete(id);
    return Promise.resolve();
  };
  search = (q: { q: string; sources?: IndexSource[]; limit: number }) => {
    const hits: EngineHit[] = [...this.docs.values()]
      .filter((d) => q.sources === undefined || q.sources.includes(d.source))
      .filter((d) => `${d.title} ${d.body}`.includes(q.q))
      .slice(0, q.limit)
      .map((d) => ({
        id: d.id,
        source: d.source,
        uri: d.uri,
        title: d.title,
        snippet: d.body.slice(0, 40),
        score: 0.9,
        updatedAt: d.updatedAt,
        meta: d.meta,
      }));
    return Promise.resolve(hits);
  };
  searchChunks = () => Promise.resolve([]);
  clear = (source?: IndexSource) => {
    for (const [id, d] of this.docs)
      if (source === undefined || d.source === source) this.docs.delete(id);
    return Promise.resolve();
  };
  health = () => Promise.resolve(this.healthy ? { ok: true } : { ok: false, message: "down" });
  stats = () => Promise.resolve({ docs: this.docs.size, chunks: 0 });
}

/** 메모리 원본을 가진 테스트 모듈: note 커넥터 + 직접 검색만 하는 소스 둘 */
const store = new Map<string, { title: string; body: string }>();
let moduleCtx: ModuleContext | null = null;

const note = (id: string): IndexDocInput | null => {
  const v = store.get(id);
  return v === undefined
    ? null
    : {
        externalId: id,
        uri: `/app/notes?path=${encodeURIComponent(id)}`,
        title: v.title,
        body: v.body,
        updatedAt: "2026-12-03T00:00:00.000Z",
        meta: { path: id },
      };
};

const testModule = defineServerModule({
  manifest: defineModule({ id: "searchtest", name: "검색 테스트", version: "1.0.0", icon: "🔎" }),
  init: (ctx) => {
    moduleCtx = ctx;
    return Promise.resolve();
  },
  searchSources: () => [
    {
      id: "notes",
      name: "메모",
      connector: {
        source: "note",
        scan: async function* () {
          yield [...store.keys()];
        },
        load: (ids) =>
          Promise.resolve(
            ids.flatMap((id) => {
              if (id === "/bad")
                return [{ ...note("/ok")!, externalId: "/bad", uri: "https://evil/" }];
              const n = note(id);
              return n === null ? [] : [n];
            }),
          ),
      },
    },
    {
      id: "people",
      name: "사람",
      search: (q) =>
        Promise.resolve([
          { id: "p1", title: `${q} 김민준`, link: "/app/contacts?uid=p1", snippet: "010" },
          { id: "p2", title: "외부 링크", link: "https://evil.example/" },
        ]),
    },
    {
      id: "broken",
      name: "고장",
      search: () => Promise.reject(new Error("boom")),
    },
  ],
});

/** SSE 응답을 이벤트 목록으로 */
async function readSse(res: Response): Promise<Array<{ event: string; data: unknown }>> {
  const text = await res.text();
  return text
    .split("\n\n")
    .map((block) => {
      const ev = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return ev === undefined || data === undefined ? null : { event: ev, data: JSON.parse(data) };
    })
    .filter((x): x is { event: string; data: unknown } => x !== null);
}

describe.skipIf(!enabled)("검색 인덱서 + API", () => {
  let h: Harness;
  let client: Client;
  const engine = new FakeEngine();

  beforeAll(async () => {
    store.set("/Notes/회의록.md", { title: "주간 회의록", body: "검색 기능 일정" });
    store.set("/Notes/레시피.md", { title: "김치찌개 레시피", body: "두부와 대파" });
    h = await createHarness({ modules: [testModule], searchEngine: engine });
    await h.core.search.settled();
    ({ client } = await completeSetup(h));
  }, 60_000);
  afterAll(async () => {
    h.core.search.stop();
    await h.close();
  });
  beforeEach(() => {
    engine.indexCalls = 0;
    engine.indexedIds = [];
  });

  it("처음 준비되면 인덱스가 비어 있으므로 전체 색인을 한다", async () => {
    expect([...engine.docs.keys()].toSorted()).toEqual([
      "note:/Notes/레시피.md",
      "note:/Notes/회의록.md",
    ]);
    const st = await client.json<{
      sources: Array<{ id: string; docs: number }>;
      engine: { status: string };
    }>("GET", "/api/search/status");
    expect(st.body.engine.status).toBe("ok");
    expect(st.body.sources.find((s) => s.id === "notes")?.docs).toBe(2);
  });

  it("같은 내용이면 다시 보내지 않는다 (멱등), 바뀌면 다시 넣고, 없어지면 지운다", async () => {
    const ctx = moduleCtx!;
    await ctx.search.changed("note", ["/Notes/회의록.md", "/Notes/회의록.md"]);
    expect(engine.indexCalls).toBe(0);

    store.set("/Notes/회의록.md", { title: "주간 회의록 (수정)", body: "검색 기능 일정" });
    await ctx.search.changed("note", ["/Notes/회의록.md"]);
    expect(engine.indexedIds).toEqual(["note:/Notes/회의록.md"]);
    expect(engine.docs.get("note:/Notes/회의록.md")?.title).toBe("주간 회의록 (수정)");

    store.delete("/Notes/레시피.md");
    await ctx.search.changed("note", ["/Notes/레시피.md"]);
    expect(engine.docs.has("note:/Notes/레시피.md")).toBe(false);
  });

  it("형식이 틀린 문서(앱 밖 링크)는 넣지 않는다", async () => {
    await moduleCtx!.search.changed("note", ["/bad"]);
    expect(engine.docs.has("note:/bad")).toBe(false);
  });

  it("접두사로 지운다 (폴더 삭제)", async () => {
    store.set("/Old/a.md", { title: "a", body: "" });
    store.set("/Old/b.md", { title: "b", body: "" });
    await moduleCtx!.search.changed("note", ["/Old/a.md", "/Old/b.md"]);
    expect(engine.docs.has("note:/Old/a.md")).toBe(true);
    store.delete("/Old/a.md");
    store.delete("/Old/b.md");
    await moduleCtx!.search.removePrefix("note", "/Old/");
    expect([...engine.docs.keys()].some((k) => k.startsWith("note:/Old/"))).toBe(false);
  });

  it("resync는 원본에 없는 문서를 정리한다", async () => {
    // 엔진/상태에만 남은 문서 (예: 알림을 놓친 삭제)
    store.set("/Ghost.md", { title: "유령", body: "" });
    await moduleCtx!.search.changed("note", ["/Ghost.md"]);
    store.delete("/Ghost.md");
    await moduleCtx!.search.resync("note");
    expect(engine.docs.has("note:/Ghost.md")).toBe(false);
  });

  it("재인덱싱(force)은 인덱스를 비우고 다시 만든다 (손상 복구)", async () => {
    engine.docs.set("note:/corrupt", {
      ...engine.docs.get("note:/Notes/회의록.md")!,
      id: "note:/corrupt",
    });
    engine.docs.delete("note:/Notes/회의록.md");
    const res = await client.json<{ jobId: string }>("POST", "/api/search/reindex", {});
    expect(res.status).toBe(202);
    expect(res.body.jobId).toMatch(/^[0-9a-f-]{36}$/);
    expect([...engine.docs.keys()]).toEqual(["note:/Notes/회의록.md"]);
    const st = await client.json<{ reindex: { running: boolean; finishedAt: string | null } }>(
      "GET",
      "/api/search/status",
    );
    expect(st.body.reindex.running).toBe(false);
    expect(st.body.reindex.finishedAt).not.toBeNull();
  });

  it("SSE: 소스마다 results → done, 마지막에 end. 실패한 소스는 error로 끝난다", async () => {
    const res = await client.req("GET", `/api/search/stream?q=${encodeURIComponent("회의록")}`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await readSse(res);
    expect(events.at(-1)?.event).toBe("end");
    const bySource = (s: string) =>
      events.filter((e) => (e.data as { source?: string }).source === s).map((e) => e.event);
    expect(bySource("notes")).toEqual(["results", "done"]);
    expect(bySource("people")).toEqual(["results", "done"]);
    expect(bySource("broken")).toEqual(["done"]);

    const notes = events.find(
      (e) => e.event === "results" && (e.data as { source: string }).source === "notes",
    )?.data as { items: Array<{ id: string; uri: string }> };
    expect(notes.items.map((i) => i.id)).toEqual(["note:/Notes/회의록.md"]);
    const people = events.find(
      (e) => e.event === "results" && (e.data as { source: string }).source === "people",
    )?.data as { items: Array<{ id: string }> };
    // 앱 밖 링크를 돌려준 결과는 버린다
    expect(people.items.map((i) => i.id)).toEqual(["p1"]);
    const doneNotes = events.find(
      (e) => e.event === "done" && (e.data as { source: string }).source === "notes",
    )?.data as { via: string };
    expect(doneNotes.via).toBe("index");
    const broken = events.find((e) => (e.data as { source?: string }).source === "broken")
      ?.data as {
      error?: string;
    };
    expect(broken.error).toBeDefined();
  });

  it("sources 파라미터로 소스를 고른다 (`@` 연락처 등)", async () => {
    const events = await readSse(await client.req("GET", "/api/search/stream?q=a&sources=people"));
    expect(events.map((e) => e.event)).toEqual(["results", "done", "end"]);
  });

  it("빈 검색어는 바로 end", async () => {
    const events = await readSse(await client.req("GET", "/api/search/stream?q=%20%20"));
    expect(events.map((e) => e.event)).toEqual(["end"]);
  });

  it("엔진이 실패하면 직접 검색이 있는 소스만 결과를 낸다", async () => {
    const original = engine.search;
    engine.search = () => Promise.reject(new Error("meili down"));
    try {
      const r = await client.json<{
        results: Array<{ source: string; items: unknown[]; error?: string }>;
      }>("GET", "/api/search?q=%ED%9A%8C%EC%9D%98");
      expect(r.body.results.find((x) => x.source === "notes")?.error).toBeDefined();
      expect(r.body.results.find((x) => x.source === "people")?.items).toHaveLength(1);
    } finally {
      engine.search = original;
    }
  });

  it("로그인하지 않으면 검색할 수 없다", async () => {
    const anon = h.client();
    expect((await anon.req("GET", "/api/search/stream?q=a")).status).toBe(401);
    expect((await anon.req("POST", "/api/search/reindex", {})).status).toBe(401);
  });

  it("잘못된 입력은 거절한다", async () => {
    expect(
      (await client.req("GET", `/api/search/stream?q=a&sources=${encodeURIComponent("a;b")}`))
        .status,
    ).toBe(400);
    expect((await client.req("GET", `/api/search/stream?q=${"a".repeat(600)}`)).status).toBe(400);
    expect((await client.req("POST", "/api/search/reindex", { source: "web" })).status).toBe(400);
  });

  it("/api/modules/health에 검색 엔진 상태가 나온다 (T5.11)", async () => {
    const r = await client.json<Record<string, { status: string }>>("GET", "/api/modules/health");
    expect(r.body["search"]?.status).toBe("ok");
    engine.healthy = false;
    const down = await client.json<Record<string, { status: string }>>(
      "GET",
      "/api/modules/health",
    );
    expect(down.body["search"]?.status).toBe("down");
    engine.healthy = true;
  });
});
