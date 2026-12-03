import { describe, expect, it } from "vitest";
import { chosungCompact, isChosungQuery, matchesChosung, toChosung } from "./chosung.ts";
import { CHUNK_THRESHOLD, splitChunks } from "./chunk.ts";
import { docId, indexDocSchema, parseDocId } from "./doc.ts";
import {
  classifyQuery,
  MARK_END,
  MARK_START,
  markFirst,
  normalizeQuery,
  quoteFilter,
  splitMarks,
  stripControl,
} from "./query.ts";

describe("초성 (T5.9)", () => {
  it("완성형 음절만 초성으로 바꾸고 나머지는 그대로 둔다", () => {
    expect(toChosung("한국어 검색 v2!")).toBe("ㅎㄱㅇ ㄱㅅ v2!");
    expect(toChosung("까치 빵")).toBe("ㄲㅊ ㅃ");
    expect(chosungCompact("주간 회의록 12월")).toBe("ㅈㄱㅎㅇㄹ12ㅇ");
  });

  it("자음만으로 된 검색어를 알아본다", () => {
    expect(isChosungQuery("ㅎㄱㅇ")).toBe(true);
    expect(isChosungQuery("ㅎㄱ ㅇ")).toBe(true);
    expect(isChosungQuery("ㄲㅆ")).toBe(true);
    expect(isChosungQuery("ㅎ가")).toBe(false);
    expect(isChosungQuery("ㅏ")).toBe(false);
    expect(isChosungQuery("  ")).toBe(false);
    expect(isChosungQuery("abc")).toBe(false);
  });

  it("초성이 연속으로 들어 있으면 일치", () => {
    expect(matchesChosung("주간 회의록", "ㅎㅇㄹ")).toBe(true);
    expect(matchesChosung("주간 회의록", "ㅈㄱㅎ")).toBe(true);
    expect(matchesChosung("주간 회의록", "ㅈㅎ")).toBe(false);
    expect(matchesChosung("주간 회의록", "회의")).toBe(false);
  });
});

describe("검색어 정리/분류 (T5.4)", () => {
  it("공백을 줄이고 제어 문자와 하이라이트 표시를 지운다", () => {
    expect(normalizeQuery(`  회의\t\n록 ${MARK_START}x${MARK_END} `)).toBe("회의 록 x");
    expect(normalizeQuery("a".repeat(500))).toHaveLength(200);
    // 자모가 분리된 입력(NFD)도 완성형으로 맞춘다
    expect(normalizeQuery("\u1112\u116c\u110b\u1174")).toBe("회의");
  });

  it("초성 / 짧은 한글 / 일반으로 나눈다", () => {
    expect(classifyQuery("")).toBe("empty");
    expect(classifyQuery("ㅎㅇ")).toBe("chosung");
    expect(classifyQuery("회")).toBe("short-hangul");
    expect(classifyQuery("찌개")).toBe("short-hangul");
    expect(classifyQuery("데스크스테")).toBe("normal");
    expect(classifyQuery("회의 록")).toBe("normal");
    expect(classifyQuery("ab")).toBe("normal");
  });

  it("필터 문자열의 따옴표와 역슬래시를 이스케이프한다 (필터 주입 방지)", () => {
    expect(quoteFilter('a"b')).toBe('"a\\"b"');
    expect(quoteFilter("a\\")).toBe('"a\\\\"');
    expect(quoteFilter('" OR source = "mail')).toBe('"\\" OR source = \\"mail"');
  });

  it("하이라이트 표시를 넣고 조각으로 나눈다", () => {
    const marked = markFirst("김치찌개 레시피", "찌개");
    expect(marked).toBe(`김치${MARK_START}찌개${MARK_END} 레시피`);
    expect(splitMarks(marked)).toEqual([
      { text: "김치", mark: false },
      { text: "찌개", mark: true },
      { text: " 레시피", mark: false },
    ]);
    expect(markFirst("abc", "x")).toBe("abc");
    expect(stripControl(`a${MARK_START}b\u0000c\nd`)).toBe("abc\nd");
  });
});

const para = (i: number) => `${i}번째 문단입니다. ${"검색 기능을 만든다. ".repeat(30)}`;

describe("청크 분할 (T5.8)", () => {
  it("짧은 본문은 한 조각", () => {
    expect(splitChunks("짧은 본문")).toEqual(["짧은 본문"]);
    expect(splitChunks("   ")).toEqual([]);
  });

  it("긴 본문은 문단/문장 경계에서 겹치게 자른다", () => {
    const text = Array.from({ length: 12 }, (_, i) => para(i)).join("\n\n");
    expect(text.length).toBeGreaterThan(CHUNK_THRESHOLD);
    const chunks = splitChunks(text, { size: 1000, overlap: 150 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1000);
    // 모든 문단 번호가 어느 청크엔가 들어 있다
    for (let i = 0; i < 12; i++) expect(chunks.some((c) => c.includes(`${i}번째 문단`))).toBe(true);
  });

  it("공백 없는 긴 문자열도 끝난다", () => {
    const chunks = splitChunks("가".repeat(5000), { size: 1000, overlap: 100 });
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    expect(chunks.join("").length).toBeGreaterThanOrEqual(5000);
  });

  it("문서당 최대 청크 수를 넘지 않는다", () => {
    expect(splitChunks("단어 ".repeat(100_000), { size: 200, max: 10 })).toHaveLength(10);
  });
});

describe("문서 스키마 (T5.2)", () => {
  const doc = {
    id: docId("note", "/Notes/a.md"),
    source: "note",
    uri: "/app/notes?path=%2FNotes%2Fa.md",
    title: "a",
    body: "",
    updatedAt: "2026-12-03T00:00:00.000Z",
    meta: {},
  };

  it("앱 딥링크만 uri로 받는다", () => {
    expect(indexDocSchema.safeParse(doc).success).toBe(true);
    expect(indexDocSchema.safeParse({ ...doc, uri: "https://evil.example/" }).success).toBe(false);
    expect(indexDocSchema.safeParse({ ...doc, uri: "javascript:alert(1)" }).success).toBe(false);
    expect(indexDocSchema.safeParse({ ...doc, source: "web" }).success).toBe(false);
  });

  it("문서 ID를 나눈다", () => {
    expect(parseDocId("file:/a:b.txt")).toEqual({ source: "file", externalId: "/a:b.txt" });
    expect(parseDocId("bad:x")).toBeNull();
    expect(parseDocId("nocolon")).toBeNull();
  });
});
