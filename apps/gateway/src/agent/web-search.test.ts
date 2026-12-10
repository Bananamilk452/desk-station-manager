import { describe, expect, it } from "vitest";
import { z } from "zod";
import { gateFor } from "./policy.ts";
import {
  cleanText,
  exaBackend,
  readLimited,
  safeResultUrl,
  searxngBackend,
  webSearchTool,
  type HttpFetch,
  type SearchBackend,
} from "./web-search.ts";

// 🔒 web_search (ADR 061): 입력 검증, 결과 URL 필터, 요약 정화/길이 제한, 키가 오류/결과에 없음,
// untrusted + 오염 후에도 자동, 호출 수 제한, 리다이렉트 거부

const signal = new AbortController().signal;
const KEY = "exa-secret-key-1234567890";

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(res: () => Response, calls: Call[] = []): HttpFetch {
  return (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(res());
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("cleanText", () => {
  it("태그/엔티티/제어 문자를 정리하고 자른다", () => {
    expect(cleanText("<b>안녕</b> &amp;\u0000  세상\n", 100)).toBe("안녕 & 세상");
    const long = cleanText("가".repeat(600), 500);
    expect(long).toHaveLength(500);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("safeResultUrl", () => {
  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "ftp://a.com/",
    "https://u:p@a.com/",
    "not url",
  ])("%s는 버린다", (u) => {
    expect(safeResultUrl(u)).toBeNull();
  });

  it("http/https는 남긴다", () => {
    expect(safeResultUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
  });
});

describe("readLimited", () => {
  it("상한을 넘으면 오류", async () => {
    await expect(readLimited(new Response("x".repeat(100)), 10)).rejects.toThrow(/너무 큽니다/);
    await expect(readLimited(new Response("abc"), 10)).resolves.toBe("abc");
  });
});

describe("searxngBackend", () => {
  it("JSON 형식, 언어, 기간을 보내고 결과를 정리한다", async () => {
    const calls: Call[] = [];
    const b = searxngBackend({
      baseUrl: "http://searxng:8080/",
      fetch: fakeFetch(
        () =>
          json({
            results: [
              {
                url: "https://a.com/1",
                title: "<em>A</em>",
                content: "요약 &lt;1&gt;",
                publishedDate: "2026-12-01T00:00:00",
              },
              { url: "javascript:alert(1)", title: "나쁨" },
              { url: "https://a.com/1", title: "중복" },
              { title: "주소 없음" },
              { url: "https://b.com/", title: null, content: null },
              { url: "https://c.com/" },
            ],
          }),
        calls,
      ),
    });
    const out = await b.search(
      { query: "테스트", count: 2, language: "ko", freshness: "month" },
      signal,
    );
    const u = new URL(calls[0]?.url ?? "");
    expect(u.origin + u.pathname).toBe("http://searxng:8080/search");
    expect(u.searchParams.get("format")).toBe("json");
    expect(u.searchParams.get("q")).toBe("테스트");
    expect(u.searchParams.get("language")).toBe("ko");
    expect(u.searchParams.get("time_range")).toBe("month");
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(out.results).toEqual([
      { title: "A", url: "https://a.com/1", snippet: "요약 <1>", publishedAt: expect.any(String) },
      { title: "https://b.com/", url: "https://b.com/", snippet: "" },
    ]);
  });

  it("리다이렉트와 JSON 비활성(403)을 오류로 알린다", async () => {
    const redirect = searxngBackend({
      baseUrl: "http://searxng:8080",
      fetch: fakeFetch(
        () => new Response(null, { status: 302, headers: { location: "http://x/" } }),
      ),
    });
    await expect(redirect.search({ query: "a", count: 5 }, signal)).rejects.toThrow(/리다이렉트/);
    const forbidden = searxngBackend({
      baseUrl: "http://searxng:8080",
      fetch: fakeFetch(() => new Response("", { status: 403 })),
    });
    await expect(forbidden.search({ query: "a", count: 5 }, signal)).rejects.toThrow(/json/);
  });

  it("연결 실패는 내부 오류 문구 없이 알린다", async () => {
    const b = searxngBackend({
      baseUrl: "http://searxng:8080",
      fetch: () => Promise.reject(new Error("getaddrinfo ENOTFOUND searxng")),
    });
    await expect(b.search({ query: "a", count: 5 }, signal)).rejects.toThrow(
      "SearXNG에 연결할 수 없습니다",
    );
  });
});

describe("exaBackend", () => {
  it("키는 헤더로만 보내고, 하이라이트와 비용을 돌려준다", async () => {
    const calls: Call[] = [];
    const b = exaBackend({
      apiKey: KEY,
      now: () => new Date("2026-12-10T00:00:00Z"),
      fetch: fakeFetch(
        () =>
          json({
            requestId: "r",
            results: [
              {
                url: "https://exa.example/a",
                title: "제목",
                publishedDate: "2026-12-09T00:00:00.000Z",
                highlights: ["하나", "둘"],
              },
            ],
            costDollars: { total: 0.007 },
          }),
        calls,
      ),
    });
    const out = await b.search({ query: "q", count: 3, freshness: "day" }, signal);
    const call = calls[0];
    expect(call?.url).toBe("https://api.exa.ai/search");
    expect(call?.url).not.toContain(KEY);
    expect(new Headers(call?.init.headers).get("x-api-key")).toBe(KEY);
    expect(typeof call?.init.body).toBe("string");
    expect(JSON.parse(call?.init.body as string)).toEqual({
      query: "q",
      type: "auto",
      numResults: 3,
      contents: { highlights: { maxCharacters: 500 } },
      startPublishedDate: "2026-12-09T00:00:00.000Z",
    });
    expect(out).toEqual({
      results: [
        {
          title: "제목",
          url: "https://exa.example/a",
          snippet: "하나 … 둘",
          publishedAt: "2026-12-09T00:00:00.000Z",
        },
      ],
      costDollars: 0.007,
    });
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it.each([
    [401, /API 키를 확인/],
    [402, /크레딧/],
    [429, /한도/],
    [500, /HTTP 500, INTERNAL_ERROR/],
  ])("HTTP %i는 키/본문 없는 메시지", async (status, pattern) => {
    const b = exaBackend({
      apiKey: KEY,
      fetch: fakeFetch(() =>
        json({ requestId: "r", error: `bad key ${KEY}`, tag: "INTERNAL_ERROR" }, status),
      ),
    });
    const err = await b.search({ query: "q", count: 1 }, signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toMatch(pattern);
    expect(msg).not.toContain(KEY);
    expect(msg).not.toContain("bad key");
  });

  it("오류 tag가 형식에 맞지 않으면 넣지 않는다", async () => {
    const b = exaBackend({
      apiKey: KEY,
      fetch: fakeFetch(() => json({ tag: "<script>" }, 500)),
    });
    await expect(b.search({ query: "q", count: 1 }, signal)).rejects.toThrow("Exa 오류 (HTTP 500)");
  });
});

function fixedBackend(): SearchBackend & { seen: number } {
  const b = {
    id: "searxng" as const,
    seen: 0,
    search: () => {
      b.seen++;
      return Promise.resolve({
        results: [{ title: "T", url: "https://a.com/", snippet: "s" }],
      });
    },
  };
  return b;
}

describe("web_search 도구", () => {
  it("read + untrusted이고 오염된 run에서도 승인 없이 실행한다", () => {
    const t = webSearchTool(fixedBackend());
    expect(t.name).toBe("web_search");
    expect(t.untrusted).toBe(true);
    expect(gateFor({ risk: t.risk, baseRisk: t.baseRisk, tainted: false })).toBe("auto");
    expect(gateFor({ risk: t.risk, baseRisk: t.baseRisk, tainted: true })).toBe("auto");
  });

  it("입력을 검증한다", async () => {
    const b = fixedBackend();
    const t = webSearchTool(b);
    for (const bad of [
      { query: "" },
      { query: "   " },
      { query: "a".repeat(401) },
      { query: "a", count: 11 },
      { query: "a", freshness: "week" },
      { query: "a", language: "ko;drop" },
    ])
      await expect(t.execute(bad, { signal })).rejects.toThrow(z.ZodError);
    expect(b.seen).toBe(0);
  });

  it("호출 수를 제한한다", async () => {
    const b = fixedBackend();
    const t = webSearchTool(b, { maxCalls: 2 });
    await t.execute({ query: "a" }, { signal });
    const out = await t.execute({ query: "b" }, { signal });
    expect(out).toEqual({
      backend: "searxng",
      query: "b",
      results: [{ title: "T", url: "https://a.com/", snippet: "s" }],
    });
    await expect(t.execute({ query: "c" }, { signal })).rejects.toThrow(/한도/);
    expect(b.seen).toBe(2);
  });
});
