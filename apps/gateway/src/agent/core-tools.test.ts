import { describe, expect, it } from "vitest";
import { compactMeta, mergeResults, searchQueries } from "./core-tools.ts";

// search 도구 도우미 (T15.12, T15.13)

describe("searchQueries", () => {
  it("query와 queries를 합치고 중복/빈 값을 빼며 5개까지", () => {
    expect(searchQueries({ query: "매출", queries: ["매출", " revenue ", "", "Q3"] })).toEqual([
      "매출",
      "revenue",
      "Q3",
    ]);
    expect(searchQueries({ queries: ["a", "b", "c", "d", "e", "f"] })).toHaveLength(5);
  });
});

describe("compactMeta", () => {
  it("날짜는 YYYY-MM-DD, 메타는 짧은 값만 (보낸 사람 객체는 글자로)", () => {
    expect(
      compactMeta("2026-12-17T09:00:00.000Z", {
        from: { name: "김민준", address: "m@example.com" },
        start: "2026-12-22T14:00",
        allDay: false,
        attendees: ["a", "b"],
        empty: "",
        long: "x".repeat(500),
      }),
    ).toEqual({
      date: "2026-12-17",
      meta: {
        from: "김민준 m@example.com",
        start: "2026-12-22T14:00",
        allDay: false,
        long: "x".repeat(200),
      },
    });
    expect(compactMeta(undefined, undefined)).toEqual({});
  });
});

const item = (key: string, doc = key) => ({
  key,
  doc,
  score: 1,
  source: "note",
  title: key,
  uri: `/app/notes?path=${doc}`,
  text: "",
});

describe("mergeResults", () => {
  it("검색어별 결과를 번갈아 합치고, 같은 결과는 한 번만, 문서당 청크 2개까지", () => {
    const out = mergeResults(
      [
        [item("a#0", "a"), item("a#1", "a"), item("a#2", "a"), item("b")],
        [item("c"), item("a#0", "a"), item("d")],
      ],
      10,
    );
    // 0번째: a#0, c / 1번째: a#1 (a#0 중복) / 2번째: a#2(문서 a는 이미 2개), d / 3번째: b
    expect(out.map((o) => o.title)).toEqual(["a#0", "c", "a#1", "d", "b"]);
    expect(out[0]).not.toHaveProperty("key");
    expect(out[0]).not.toHaveProperty("score");
  });

  it("최대 개수에서 멈춘다", () => {
    expect(mergeResults([[item("a"), item("b"), item("c")]], 2)).toHaveLength(2);
  });
});
