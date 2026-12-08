import { describe, expect, it } from "vitest";
import { gateFor } from "./policy.ts";
import {
  checkWebUrl,
  htmlToReadable,
  isPublicAddress,
  resolvePublic,
  webTools,
  type Fetcher,
  type RawResponse,
} from "./web-tools.ts";

// 🔒 web_fetch: 사설망/내부 주소 거부(리다이렉트, DNS 결과 포함), 결과는 untrusted, tainted run에서는 승인

const signal = new AbortController().signal;

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.5",
    "192.168.0.1",
    "169.254.169.254",
    "100.100.1.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
  ])("%s는 거부한다", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "%s는 허용한다",
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );
});

describe("checkWebUrl", () => {
  it.each([
    "file:///etc/passwd",
    "ftp://example.com/",
    "http://localhost:8080/",
    "http://postgres:5432/",
    "http://gateway/api",
    "http://intranet/",
    "http://nas.local/",
    "http://192.168.0.10/",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data",
    "https://user:pw@example.com/",
    "not a url",
  ])("%s는 거부한다", (u) => {
    expect(checkWebUrl(u).ok).toBe(false);
  });

  it("공개 주소는 허용하고 #조각은 뗀다", () => {
    const r = checkWebUrl("https://example.com/a?b=1#x");
    expect(r.ok && r.url.href).toBe("https://example.com/a?b=1");
    expect(checkWebUrl("http://[2606:4700:4700::1111]/").ok).toBe(true);
  });
});

describe("resolvePublic", () => {
  it("DNS 결과 중 하나라도 내부 주소면 거부한다 (DNS 재바인딩/사설 레코드)", async () => {
    await expect(
      resolvePublic("evil.example", () =>
        Promise.resolve([
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.5", family: 4 },
        ]),
      ),
    ).rejects.toThrow(/내부 주소/);
    await expect(
      resolvePublic("ok.example", () => Promise.resolve([{ address: "1.1.1.1", family: 4 }])),
    ).resolves.toEqual({ address: "1.1.1.1", family: 4 });
  });
});

describe("htmlToReadable", () => {
  it("스크립트/스타일을 빼고 제목, 목록, 링크, 코드를 남긴다", () => {
    const html = `<html><head><title>제목 &amp; 부제</title><style>.x{}</style></head>
      <body><nav>메뉴</nav><script>alert(1)</script>
      <h1>안녕</h1><p>본문 <a href="/b">링크</a></p><ul><li>하나</li><li>둘</li></ul>
      <pre><code>const a = 1 &lt; 2;</code></pre></body></html>`;
    const r = htmlToReadable(html, new URL("https://example.com/a/"));
    expect(r.title).toBe("제목 & 부제");
    expect(r.text).toContain("# 안녕");
    expect(r.text).toContain("[링크](https://example.com/b)");
    expect(r.text).toContain("- 하나");
    expect(r.text).toContain("const a = 1 < 2;");
    expect(r.text).not.toContain("alert");
    expect(r.text).not.toContain("메뉴");
  });
});

function fake(map: Record<string, Partial<RawResponse>>, calls: string[] = []): Fetcher {
  return (url) => {
    calls.push(url.href);
    const r = map[url.href];
    if (r === undefined) return Promise.reject(new Error(`unexpected ${url.href}`));
    return Promise.resolve({
      status: 200,
      contentType: "text/html; charset=utf-8",
      location: null,
      body: Buffer.alloc(0),
      truncated: false,
      ...r,
    });
  };
}

describe("web_fetch", () => {
  it("read지만 원래 위험도가 external이라 외부 콘텐츠를 읽은 run에서는 승인 + 본인 확인", () => {
    const [t] = webTools({ fetcher: fake({}) });
    expect(t?.untrusted).toBe(true);
    const gate = (tainted: boolean) =>
      gateFor({ risk: t?.risk ?? "read", baseRisk: t?.baseRisk ?? "read", tainted });
    expect(gate(false)).toBe("auto");
    expect(gate(true)).toBe("approve_reauth");
  });

  it("내부 주소로의 리다이렉트를 거부한다", async () => {
    const calls: string[] = [];
    const [t] = webTools({
      fetcher: fake(
        { "https://example.com/": { status: 302, location: "http://169.254.169.254/" } },
        calls,
      ),
    });
    await expect(t?.execute({ url: "https://example.com/" }, { signal })).rejects.toThrow(
      /리다이렉트 거부/,
    );
    expect(calls).toEqual(["https://example.com/"]);
  });

  it("리다이렉트를 따라가 본문을 나눠 돌려준다", async () => {
    const body = `<title>T</title><p>${"가".repeat(1500)}</p>`;
    const [t] = webTools({
      fetcher: fake({
        "https://example.com/": { status: 301, location: "/final" },
        "https://example.com/final": { body: Buffer.from(body) },
      }),
    });
    const out = (await t?.execute(
      { url: "https://example.com/", maxChars: 1000 },
      { signal },
    )) as Record<string, unknown>;
    expect(out["url"]).toBe("https://example.com/final");
    expect(out["title"]).toBe("T");
    expect(String(out["content"])).toHaveLength(1000);
    expect(out["nextStartIndex"]).toBe(1000);
  });

  it("텍스트가 아닌 응답은 읽지 않는다", async () => {
    const [t] = webTools({
      fetcher: fake({
        "https://example.com/x.zip": { contentType: "application/zip", body: Buffer.from("PK") },
      }),
    });
    const out = (await t?.execute({ url: "https://example.com/x.zip" }, { signal })) as Record<
      string,
      unknown
    >;
    expect(out["content"]).toBeUndefined();
    expect(out["error"]).toBeDefined();
  });
});
