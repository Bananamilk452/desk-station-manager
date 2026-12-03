import { describe, expect, it } from "vitest";
import {
  htmlToText,
  proxyUrlFor,
  rewriteCss,
  sanitizeHtml,
  signProxyUrl,
  textToHtml,
  verifyProxySignature,
} from "./sanitize.ts";

// 🔒 T4.5: HTML 정화 + 원격 이미지 차단 (ADR 024)

const KEY = Buffer.alloc(32, 7);
const view = (html: string, allowRemote = false) =>
  sanitizeHtml(html, {
    mode: "view",
    allowRemote,
    proxy: (u) => proxyUrlFor(u, KEY),
    cid: (id) => (id === "logo@x" ? "data:image/png;base64,iVBORw0KGgo=" : null),
  });

describe("스크립트/이벤트/위험 요소 제거", () => {
  const vectors: Array<[string, RegExp]> = [
    ["<script>alert(1)</script><p>hi</p>", /script|alert/i],
    ['<img src=x onerror="alert(1)">', /onerror|alert/i],
    ['<a href="javascript:alert(1)">x</a>', /javascript/i],
    ['<a href="JaVaScRiPt:alert(1)">x</a>', /javascript/i],
    ['<a href="&#106;avascript:alert(1)">x</a>', /javascript|&#106;/i],
    ['<a href=" javascript:alert(1)">x</a>', /javascript/i],
    ['<a href="vbscript:msgbox(1)">x</a>', /vbscript/i],
    ['<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>', /data:/i],
    ['<iframe src="https://evil.example"></iframe>', /iframe|evil/i],
    ['<object data="x.swf"></object><embed src="x.swf">', /object|embed|swf/i],
    ['<form action="https://evil.example"><input name=p></form>', /form|input|evil/i],
    ['<base href="https://evil.example/">', /base|evil/i],
    ['<meta http-equiv="refresh" content="0;url=https://evil.example">', /meta|refresh/i],
    ['<link rel=stylesheet href="https://evil.example/x.css">', /link|evil/i],
    ["<svg><script>alert(1)</script></svg>", /svg|script/i],
    ['<svg onload="alert(1)"></svg>', /svg|onload/i],
    ['<math><mi xlink:href="javascript:alert(1)">x</mi></math>', /math|javascript/i],
    ['<div onclick="alert(1)" onmouseover="x()">t</div>', /onclick|onmouseover/i],
    ['<body onload="alert(1)">t</body>', /onload/i],
    ['<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">', /svg\+xml/i],
    ['<video poster="https://evil.example/p.png"></video>', /video|evil/i],
    ['<button formaction="https://evil.example">b</button>', /button|formaction/i],
    ["<template><img src=x onerror=alert(1)></template>", /onerror|template/i],
    ['<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>', /onerror/i],
  ];
  it.each(vectors)("%s", (input, bad) => {
    expect(view(input).html).not.toMatch(bad);
  });

  it("data-* 속성과 srcset은 남기지 않는다 (차단 표시만 예외)", () => {
    const out = view('<p data-track="1">a</p><img srcset="https://t.example/a.png 1x">').html;
    expect(out).not.toContain("data-track");
    expect(out).not.toContain("srcset");
  });

  it("일반 서식과 표, style은 남긴다", () => {
    const out = view(
      '<table style="width:100%"><tr><td bgcolor="#fff"><b>굵게</b> <i>기울임</i></td></tr></table><style>p{color:red}</style>',
    ).html;
    expect(out).toContain("<table");
    expect(out).toContain("<b>굵게</b>");
    expect(out).toContain("p{color:red}");
  });
});

describe("링크", () => {
  it("http(s)/mailto/tel만 남기고 새 창 + noopener", () => {
    const out = view(
      '<a href="https://example.com/a">a</a><a href="mailto:me@example.com">m</a><a href="ftp://x">f</a>',
    ).html;
    expect(out).toContain('href="https://example.com/a"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('href="mailto:me@example.com"');
    expect(out).not.toContain("ftp:");
  });

  it("상대 경로 링크는 지운다 (gateway 경로로 이동 금지)", () => {
    expect(view('<a href="/api/accounts">x</a>').html).not.toContain("/api/accounts");
  });
});

describe("원격 이미지 기본 차단 (T4.5)", () => {
  it("img/background/style url/style 요소/@import/image-set를 모두 막고 개수를 센다", () => {
    const html = [
      '<img src="https://tracker.example/p.gif">',
      '<img src="//tracker.example/p2.gif">',
      '<table><tr><td background="http://tracker.example/bg.png">x</td></tr></table>',
      '<div style="background-image:url(https://tracker.example/s.png)">x</div>',
      '<div style="background:u\\72l(https://tracker.example/esc.png)">x</div>',
      "<style>@import url(https://tracker.example/i.css); .a{background:url('https://tracker.example/c.png')}</style>",
      "<div style=\"background-image:image-set('https://tracker.example/set.png' 1x)\">x</div>",
    ].join("");
    const res = view(html);
    expect(res.html).not.toContain("tracker.example");
    expect(res.blockedRemote).toBe(8);
    expect(res.html).toContain('data-desk-blocked="1"');
  });

  it("허용하면 서명한 프록시 주소로 바꾼다 (원격 서버에 직접 가지 않는다)", () => {
    const res = view(
      '<img src="https://img.example/a.png?x=1"><div style="background:url(https://img.example/b.png)">b</div>',
      true,
    );
    expect(res.blockedRemote).toBe(0);
    expect(res.html).not.toMatch(/src="https:\/\/img\.example/);
    const m = /src="([^"]+)"/.exec(res.html);
    expect(m?.[1]).toMatch(/^\/api\/modules\/mail\/proxy\?u=/);
    const url = new URL(m?.[1]?.replaceAll("&amp;", "&") ?? "", "http://x");
    expect(url.searchParams.get("u")).toBe("https://img.example/a.png?x=1");
    expect(
      verifyProxySignature("https://img.example/a.png?x=1", url.searchParams.get("s") ?? "", KEY),
    ).toBe(true);
    expect(res.html).toContain("/api/modules/mail/proxy?u=https%3A%2F%2Fimg.example%2Fb.png");
  });

  it("cid: 이미지는 인라인 첨부로, 모르는 cid는 지운다", () => {
    const res = view('<img src="cid:logo@x"><img src="cid:unknown@x">');
    expect(res.html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(res.html.match(/<img/g)).toHaveLength(2);
    expect(res.html).toContain('data-desk-blocked="1"');
  });

  it("data: 이미지는 래스터 형식만", () => {
    expect(view('<img src="data:image/png;base64,AAAA">').html).toContain("data:image/png");
    expect(view('<img src="data:text/html;base64,AAAA">').html).not.toContain("data:text");
  });
});

describe("작성 모드", () => {
  it("보낼 메일은 원격 이미지를 그대로 두고 스크립트만 지운다", () => {
    const res = sanitizeHtml('<p>hi</p><img src="https://img.example/a.png"><script>x()</script>', {
      mode: "compose",
    });
    expect(res.html).toContain('src="https://img.example/a.png"');
    expect(res.html).not.toContain("script");
    expect(res.blockedRemote).toBe(0);
  });
});

describe("CSS 재작성", () => {
  it("expression/behavior/-moz-binding/javascript:를 없앤다", () => {
    const ctx = { opts: { mode: "view" as const }, blocked: 0 };
    const out = rewriteCss(
      "width:expression(alert(1));behavior:url(x.htc);-moz-binding:url(x.xml);background:javascript:alert(1)",
      ctx,
    );
    expect(out).not.toMatch(/expression\(|behavior:|-moz-binding:|javascript:/i);
  });
});

describe("평문/미리보기", () => {
  it("평문은 이스케이프하고 링크만 살린다", () => {
    const html = textToHtml("<b>x</b> https://example.com/a?b=1&c=2");
    expect(html).toContain("&lt;b&gt;");
    expect(view(html).html).toContain('href="https://example.com/a?b=1&amp;c=2"');
  });

  it("HTML → 평문", () => {
    expect(htmlToText("<p>안녕<br>하세요</p><style>p{}</style><div>둘째</div>")).toBe(
      "안녕\n하세요\n둘째",
    );
  });
});

describe("프록시 서명", () => {
  it("다른 URL이나 위조 서명은 거부한다", () => {
    const sig = signProxyUrl("https://a.example/x.png", KEY);
    expect(verifyProxySignature("https://a.example/x.png", sig, KEY)).toBe(true);
    expect(verifyProxySignature("https://a.example/y.png", sig, KEY)).toBe(false);
    expect(verifyProxySignature("https://a.example/x.png", "AAAA", KEY)).toBe(false);
    expect(verifyProxySignature("https://a.example/x.png", sig, Buffer.alloc(32, 1))).toBe(false);
  });
});
