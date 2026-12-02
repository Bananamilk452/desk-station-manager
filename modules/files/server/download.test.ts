import { describe, expect, it } from "vitest";
import { contentDisposition, contentHeaders, parseRange } from "./download.ts";

// T2.3 Range 해석, 🔒 파일 응답 헤더(같은 출처 XSS 방지)

describe("parseRange", () => {
  const size = 1000;
  it.each([
    [undefined, { type: "full" }],
    ["", { type: "full" }],
    ["bytes=0-99", { type: "partial", start: 0, end: 99 }],
    ["bytes=500-", { type: "partial", start: 500, end: 999 }],
    ["bytes=-100", { type: "partial", start: 900, end: 999 }],
    ["bytes=-5000", { type: "partial", start: 0, end: 999 }],
    ["bytes=990-5000", { type: "partial", start: 990, end: 999 }],
    ["bytes=1000-", { type: "unsatisfiable" }],
    ["bytes=-0", { type: "unsatisfiable" }],
    ["bytes=50-10", { type: "full" }],
    ["bytes=0-1,5-6", { type: "full" }],
    ["items=0-1", { type: "full" }],
    ["bytes=abc", { type: "full" }],
    ["bytes=-", { type: "full" }],
    ["bytes=0-99999999999999999999", { type: "full" }],
  ])("%j", (header, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });

  it("빈 파일은 모든 범위가 만족 불가", () => {
    expect(parseRange("bytes=0-", 0)).toEqual({ type: "unsatisfiable" });
    expect(parseRange("bytes=-1", 0)).toEqual({ type: "unsatisfiable" });
  });
});

describe("contentHeaders", () => {
  it("이미지/영상/PDF는 inline으로 원래 형식", () => {
    for (const [name, mime] of [
      ["a.png", "image/png"],
      ["b.mp4", "video/mp4"],
      ["c.pdf", "application/pdf"],
      ["d.mp3", "audio/mpeg"],
    ] as const) {
      const h = contentHeaders(name, { download: false, textLike: false });
      expect(h["Content-Type"]).toBe(mime);
      expect(h["Content-Disposition"]).toMatch(/^inline;/);
    }
  });

  it.each(["evil.html", "evil.htm", "evil.svg", "evil.js", "evil.xml", "evil.xhtml"])(
    "스크립트를 실행할 수 있는 형식(%s)은 원래 형식으로 보내지 않는다",
    (name) => {
      const h = contentHeaders(name, { download: false, textLike: false });
      expect(h["Content-Type"]).toBe("application/octet-stream");
      expect(h["Content-Disposition"]).toMatch(/^attachment;/);
      const asText = contentHeaders(name, { download: false, textLike: true });
      expect(asText["Content-Type"]).toBe("text/plain; charset=utf-8");
    },
  );

  it("모든 응답에 sandbox CSP와 nosniff", () => {
    const h = contentHeaders("a.png", { download: false, textLike: false });
    expect(h["Content-Security-Policy"]).toMatch(/^sandbox;/);
    expect(h["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
  });

  it("download=1이면 항상 attachment", () => {
    const h = contentHeaders("a.png", { download: true, textLike: false });
    expect(h["Content-Disposition"]).toMatch(/^attachment;/);
    expect(h["Content-Type"]).toBe("application/octet-stream");
  });
});

describe("contentDisposition", () => {
  it("UTF-8 이름은 filename*로, ASCII 대체 이름의 따옴표/역슬래시는 바꾼다", () => {
    expect(contentDisposition('보고서 "최종".pdf', "attachment")).toBe(
      `attachment; filename="___ ____.pdf"; filename*=UTF-8''%EB%B3%B4%EA%B3%A0%EC%84%9C%20%22%EC%B5%9C%EC%A2%85%22.pdf`,
    );
    expect(contentDisposition("a\r\nSet-Cookie: x.txt", "inline")).not.toMatch(/[\r\n]/);
  });
});
