import type { SerializedModule } from "@desk/module-sdk";
import { MARK_END, MARK_START } from "@desk/search";
import { describe, expect, it } from "vitest";
import { calculate, normalizeExpr } from "./calc.ts";
import { boostMap, frecency, loadUsage, recordUsage, type UsageStorage } from "./frecency.ts";
import { buildInstantItems, matchInstant } from "./instant.ts";
import { parseInput } from "./prefix.ts";
import { applyEvent, parseSseChunk, type StreamState } from "./stream.ts";

describe("접두사 (SPEC 7.8)", () => {
  it.each([
    ["회의록", "all", "회의록"],
    ["  > 새 메일 ", "action", "새 메일"],
    ["=1+2", "calc", "1+2"],
    ["@김민준", "contact", "김민준"],
    ["? 오늘 일정 뭐야", "agent", "오늘 일정 뭐야"],
    ["!ls -la", "terminal", "ls -la"],
    ["", "all", ""],
  ])("%s", (raw, mode, text) => {
    expect(parseInput(raw)).toEqual({ mode, text });
  });
});

describe("= 계산 (T5.17)", () => {
  it("일반 식, 함수, 단위, 한국어 입력 습관", async () => {
    expect(await calculate("1,200 × 1.1")).toEqual({ ok: true, value: "1320" });
    expect(await calculate("sqrt(16) + 2^3")).toEqual({ ok: true, value: "12" });
    expect(await calculate("10 km to m")).toEqual({ ok: true, value: "10000 m" });
    expect(await calculate("1/3")).toEqual({ ok: true, value: "0.333333333333" });
    expect(normalizeExpr("10÷4")).toBe("10/4");
  });

  it("🔒 식 안에서 import/evaluate/parse/createUnit 등을 쓸 수 없다", async () => {
    for (const expr of [
      "import({x: 1}, {override: true})",
      'evaluate("1+1")',
      'parse("1+1")',
      'createUnit("foo")',
      'simplify("x+x")',
      'derivative("x^2", "x")',
      "compile('1')",
    ]) {
      const r = await calculate(expr);
      expect({ expr, ok: r.ok }).toEqual({ expr, ok: false });
    }
  });

  it("틀린 식, 빈 식, 너무 긴 식, 함수 값은 오류", async () => {
    expect((await calculate("1 +")).ok).toBe(false);
    expect((await calculate("")).ok).toBe(false);
    expect((await calculate("1+".repeat(200))).ok).toBe(false);
    expect((await calculate("f(x) = x^2")).ok).toBe(false);
  });
});

function memoryStorage(): UsageStorage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

describe("최근/빈도 가중치 (T5.22)", () => {
  it("자주, 최근에 쓴 항목일수록 점수가 높다", () => {
    const now = Date.UTC(2026, 11, 3);
    expect(frecency({ count: 5, last: now }, now)).toBeGreaterThan(
      frecency({ count: 1, last: now }, now),
    );
    expect(frecency({ count: 3, last: now }, now)).toBeGreaterThan(
      frecency({ count: 3, last: now - 14 * 86_400_000 }, now),
    );
  });

  it("기록하고 다시 읽는다. 깨진 저장값은 무시한다", () => {
    const s = memoryStorage();
    recordUsage({ key: "app:mail", title: "메일" }, 1000, s);
    recordUsage({ key: "app:mail", title: "메일" }, 2000, s);
    recordUsage({ key: "app:notes", title: "메모" }, 2000, s);
    const list = loadUsage(s);
    expect(list[0]).toMatchObject({ key: "app:mail", count: 2, last: 2000 });
    expect(boostMap(list, 2000).get("app:mail")).toBeGreaterThan(
      boostMap(list, 2000).get("app:notes") ?? 0,
    );
    s.setItem("desk.spotlight.usage", "{not json");
    expect(loadUsage(s)).toEqual([]);
  });
});

const MODULES: SerializedModule[] = [
  {
    id: "mail",
    name: "메일",
    version: "1",
    icon: "✉️",
    app: { defaultSize: { w: 800, h: 600 } },
    actions: [
      {
        id: "mail.compose",
        title: "새 메일 쓰기",
        keywords: ["compose"],
        run: { type: "open-app", appId: "mail", params: { compose: "new" } },
      },
      {
        id: "mail.evil",
        title: "외부 호출",
        run: { type: "http", method: "POST", path: "https://evil.example/" },
      },
    ],
  },
  { id: "notes", name: "메모", version: "1", icon: "📝", app: { defaultSize: { w: 800, h: 600 } } },
  {
    id: "settings",
    name: "설정",
    version: "1",
    icon: "⚙️",
    app: { defaultSize: { w: 800, h: 600 } },
  },
];

describe("즉시 층 (T5.14)", () => {
  const items = buildInstantItems(MODULES, () => true);

  it("앱, 액션, 설정 항목을 만든다. gateway 밖으로 가는 http 액션은 뺀다", () => {
    const keys = items.map((i) => i.key);
    expect(keys).toEqual(
      expect.arrayContaining(["app:mail", "action:mail.compose", "setting:search"]),
    );
    expect(keys).not.toContain("action:mail.evil");
  });

  it("퍼지 매칭 (한글, 영문 키워드)", () => {
    expect(matchInstant(items, "메일")[0]?.item.key).toBe("app:mail");
    expect(matchInstant(items, "새메일").map((r) => r.item.key)).toContain("action:mail.compose");
    expect(matchInstant(items, "compose")[0]?.item.key).toBe("action:mail.compose");
    expect(matchInstant(items, "zzzz")).toEqual([]);
  });

  it("초성으로 찾는다 (T5.9)", () => {
    expect(matchInstant(items, "ㅁㅁ").map((r) => r.item.key)).toEqual(["app:notes"]);
    expect(matchInstant(items, "ㅅㅁㅇ").map((r) => r.item.key)).toContain("action:mail.compose");
  });

  it("사용 기록 가산점이 순서를 바꾼다", () => {
    const boost = new Map([["setting:notifications", 0.9]]);
    expect(matchInstant(items, "알림", boost)[0]?.item.key).toBe("setting:notifications");
  });
});

describe("SSE 읽기 (T5.15)", () => {
  it("조각난 본문에서 이벤트를 나누고 나머지를 남긴다", () => {
    const events: Array<[string, string]> = [];
    const rest = parseSseChunk(
      'event: results\ndata: {"source":"mail","items":[]}\n\nevent: done\ndata: {"sou',
      (e, d) => events.push([e, d]),
    );
    expect(events).toEqual([["results", '{"source":"mail","items":[]}']]);
    expect(rest).toBe('event: done\ndata: {"sou');
  });

  it("results/done/end를 소스별 상태로 합친다. 형식이 틀린 이벤트는 무시한다", () => {
    let s: StreamState = { query: "q", results: [], finished: false };
    s = applyEvent(
      s,
      "results",
      JSON.stringify({
        source: "notes",
        items: [
          { id: "note:/a.md", title: `${MARK_START}회의${MARK_END}록`, uri: "/app/notes?path=a" },
        ],
      }),
    );
    s = applyEvent(s, "done", JSON.stringify({ source: "notes", tookMs: 12, via: "index" }));
    s = applyEvent(s, "done", JSON.stringify({ source: "mail", tookMs: 30, error: "실패" }));
    s = applyEvent(s, "results", "{broken");
    s = applyEvent(s, "results", JSON.stringify({ source: 1 }));
    expect(s.results).toEqual([
      expect.objectContaining({ source: "notes", done: true, via: "index", tookMs: 12 }),
      expect.objectContaining({ source: "mail", done: true, error: "실패", items: [] }),
    ]);
    expect(s.finished).toBe(false);
    expect(applyEvent(s, "end", "{}").finished).toBe(true);
  });
});
