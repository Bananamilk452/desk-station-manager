import { describe, expect, it } from "vitest";
import { cleanFileName, filterShare } from "../share-target/service.ts";
import {
  API_TOKEN_RE,
  apiTokenMatches,
  generateApiToken,
  hashApiToken,
  parseBearer,
  prefixOf,
} from "./tokens.ts";

// 🔒 API 토큰 형식/비교와 공유 내용 거르기 (T13.11~T13.13)

const file = (name: string, type: string, size: number) => ({
  name,
  type,
  size,
  data: new Uint8Array(size),
});

describe("api tokens", () => {
  it("generates capture-prefixed random tokens and compares hashes", () => {
    const a = generateApiToken();
    const b = generateApiToken();
    expect(a).toMatch(API_TOKEN_RE);
    expect(a).not.toBe(b);
    expect(prefixOf(a)).toBe(a.slice(0, 12));
    expect(apiTokenMatches(a, hashApiToken(a))).toBe(true);
    expect(apiTokenMatches(b, hashApiToken(a))).toBe(false);
    expect(apiTokenMatches(a, "zz")).toBe(false);
  });

  it("parses only well-formed bearer headers", () => {
    const t = generateApiToken();
    expect(parseBearer(`Bearer ${t}`)).toBe(t);
    expect(parseBearer(`bearer   ${t}  `)).toBe(t);
    expect(parseBearer(t)).toBeNull();
    expect(parseBearer(`Basic ${t}`)).toBeNull();
    expect(parseBearer(`Bearer ${t} extra`)).toBeNull();
    expect(parseBearer("Bearer dsk_cap_short")).toBeNull();
    expect(parseBearer(`Bearer ${t.replace("dsk_cap_", "dsk_adm_")}`)).toBeNull();
    expect(parseBearer(undefined)).toBeNull();
    expect(parseBearer(`Bearer ${"x".repeat(300)}`)).toBeNull();
  });
});

describe("share filtering", () => {
  const text = { id: "t.text", name: "t", accepts: { text: true, url: true } };
  const files = {
    id: "t.files",
    name: "f",
    accepts: { files: { accept: ["image/*"], maxBytes: 10, maxCount: 2 } },
  };
  it("keeps http(s) links, moves other schemes into text, finds links inside text", () => {
    const r = filterShare(text, { url: "javascript:alert(1)", text: "보기", files: [] });
    expect(r.input.url).toBeNull();
    expect(r.input.text).toBe("보기\njavascript:alert(1)");
    const ok = filterShare(text, { url: " https://a.test/x ", files: [] });
    expect(ok.input.url).toBe("https://a.test/x");
    const urlOnly = filterShare(
      { id: "t.u", name: "u", accepts: { url: true } },
      { text: "이거 봐 https://b.test/y 재밌음", files: [] },
    );
    expect(urlOnly.input.url).toBe("https://b.test/y");
    expect(urlOnly.skipped).toEqual(["텍스트"]);
  });

  it("strips control characters and drops formats the target does not take", () => {
    const r = filterShare(text, {
      title: "a\u0000b",
      text: "x\u0007y",
      files: [file("a.png", "image/png", 3)],
    });
    expect(r.input.title).toBe("ab");
    expect(r.input.text).toBe("xy");
    expect(r.input.files).toEqual([]);
    expect(r.skipped).toEqual(["이 위치가 받지 않는 파일 1개"]);
  });

  it("enforces file size and count limits", () => {
    expect(() => filterShare(files, { files: [file("a.png", "image/png", 11)] })).toThrow(
      /너무 큽니다/,
    );
    expect(() =>
      filterShare(files, { files: [file("a.png", "image/png", 5)] }, { maxBytes: 4 }),
    ).toThrow(/너무 큽니다/);
    expect(() =>
      filterShare(files, {
        files: [
          file("a.png", "image/png", 1),
          file("b.png", "image/png", 1),
          file("c.png", "image/png", 1),
        ],
      }),
    ).toThrow(/2개까지/);
    expect(() => filterShare(files, { text: "글", files: [] })).toThrow(
      /받을 수 있는 내용이 없습니다/,
    );
  });

  it("cleans file names (no path parts or control characters)", () => {
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("C:\\Users\\a\\b.txt")).toBe("b.txt");
    expect(cleanFileName("a\u0001b.png")).toBe("ab.png");
  });
});
