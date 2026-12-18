import type { ChunkHit } from "@desk/search";
import { describe, expect, it } from "vitest";
import type { SearchService } from "../search/service.ts";
import { searchTool } from "./core-tools.ts";

// search 도구 (T6.25, T10.18 🔒, T15.12, T15.13): 청크 + 문서 결과 합치기, AI 금지 항목 제외, 여러 검색어

const chunk = (docId: string, uri: string, text: string, score = 0.9): ChunkHit => ({
  docId,
  source: "note",
  uri,
  title: uri,
  text,
  n: 0,
  score,
  updatedAt: "2026-12-01T00:00:00.000Z",
  meta: { path: uri },
});

function fakeSearch(over: {
  chunks?: (q: string) => ChunkHit[];
  items?: (
    sourceId: string,
    q: string,
  ) => Array<{
    id: string;
    title: string;
    uri: string;
    snippet?: string;
    score?: number;
    updatedAt?: string;
    meta?: Record<string, unknown>;
  }>;
}): { svc: SearchService; calls: string[] } {
  const calls: string[] = [];
  const svc = {
    sources: () => [
      { id: "notes", name: "메모", moduleId: "notes", indexed: true },
      { id: "mail", name: "메일", moduleId: "mail", indexed: true },
    ],
    chunks: (q: string) => {
      calls.push(`chunks:${q}`);
      return Promise.resolve(over.chunks?.(q) ?? []);
    },
    searchSource: (id: string, q: string) => {
      calls.push(`${id}:${q}`);
      return Promise.resolve({ via: "index" as const, items: over.items?.(id, q) ?? [] });
    },
  } as unknown as SearchService;
  return { svc, calls };
}

// /Secret 아래 메모와 id가 blocked로 시작하는 메일은 AI 금지
const policy = {
  checkDoc: (source: string, externalId: string) =>
    Promise.resolve(!externalId.startsWith("/Secret") && !externalId.startsWith("blocked")),
};

const ctx = { signal: new AbortController().signal };
const run = async (svc: SearchService, input: Record<string, unknown>) =>
  (await searchTool(svc, policy).execute(input, ctx)) as {
    items: Array<Record<string, unknown>>;
    aiBlockedCount?: number;
    hint?: string;
  };

describe("search tool", () => {
  it("긴 문서 청크와 짧은 문서를 함께 돌려주고, 청크가 있는 문서는 스니펫을 빼며, 날짜/메타를 붙인다", async () => {
    const { svc } = fakeSearch({
      chunks: () => [
        chunk("note:/Notes/긴.md", "/app/notes?path=%2FNotes%2F긴.md", "긴 본문 조각"),
      ],
      items: (id) =>
        id === "notes"
          ? [
              {
                id: "/Notes/긴.md",
                title: "긴",
                uri: "/app/notes?path=%2FNotes%2F긴.md",
                snippet: "스니펫",
              },
              {
                id: "/Notes/짧은.md",
                title: "짧은 \u0002메모\u0003",
                uri: "/app/notes?path=%2FNotes%2F짧은.md",
                snippet: "짧다",
                score: 0.5,
                updatedAt: "2026-12-10T00:00:00.000Z",
              },
            ]
          : [
              {
                id: "m1",
                title: "메일",
                uri: "/app/mail?message=m1",
                snippet: "본문",
                score: 0.7,
                meta: { from: { name: "김민준", address: "m@example.com" } },
              },
            ],
    });
    const r = await run(svc, { query: "회의" });
    expect(r.items.map((i) => i["text"])).toEqual(["긴 본문 조각", "본문", "짧다"]);
    expect(r.items[0]).toMatchObject({ date: "2026-12-01" });
    expect(r.items[1]).toMatchObject({ meta: { from: "김민준 m@example.com" } });
    expect(r.items[2]).toMatchObject({ title: "짧은 메모", date: "2026-12-10" });
  });

  it("🔒 AI 금지 항목은 청크와 문서 결과 모두에서 빼고 개수만 알린다", async () => {
    const { svc } = fakeSearch({
      chunks: () => [
        chunk("note:/Secret/급여.md", "/app/notes?path=%2FSecret%2F급여.md", "급여 비밀"),
        chunk("note:/Notes/공개.md", "/app/notes?path=%2FNotes%2F공개.md", "공개 내용"),
      ],
      items: (id) =>
        id === "notes"
          ? [
              {
                id: "/Secret/다른.md",
                title: "비밀 메모",
                uri: "/app/notes?path=%2FSecret%2F다른.md",
                snippet: "비밀",
              },
            ]
          : [
              {
                id: "blocked-1",
                title: "금지 메일",
                uri: "/app/mail?message=blocked-1",
                snippet: "금지",
              },
            ],
    });
    const r = await run(svc, { query: "급여" });
    expect(JSON.stringify(r.items)).not.toMatch(/비밀|금지|Secret|blocked/);
    expect(r.items.map((i) => i["text"])).toEqual(["공개 내용"]);
    expect(r.aiBlockedCount).toBe(3);
  });

  it("여러 검색어를 한 번에 찾아 합친다 (중복 제거)", async () => {
    const { svc, calls } = fakeSearch({
      items: (id, q) =>
        id === "notes"
          ? q === "매출"
            ? []
            : [
                {
                  id: "/Notes/Q3.md",
                  title: "Q3 결산",
                  uri: "/app/notes?path=%2FNotes%2FQ3.md",
                  snippet: "revenue 120억",
                },
              ]
          : [],
    });
    const r = await run(svc, { query: "매출", queries: ["revenue", "결산", "revenue"] });
    expect(calls.filter((c) => c.startsWith("notes:"))).toEqual([
      "notes:매출",
      "notes:revenue",
      "notes:결산",
    ]);
    expect(r.items).toHaveLength(1);
    expect(r.hint).toBeUndefined();
  });

  it("결과가 없으면 다시 찾으라는 힌트를 준다", async () => {
    const { svc } = fakeSearch({});
    const r = await run(svc, { query: "없음" });
    expect(r.items).toEqual([]);
    expect(r.hint).toContain("queries");
  });

  it("query와 queries가 모두 없으면 입력 오류", async () => {
    const { svc } = fakeSearch({});
    await expect(run(svc, { sources: ["note"] })).rejects.toThrow(/query나 queries/);
  });
});
