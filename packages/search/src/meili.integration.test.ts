import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IndexDoc } from "./doc.ts";
import { MeiliEngine } from "./meili.ts";
import { MARK_START } from "./query.ts";

// 실제 Meilisearch로 한국어 검색을 확인한다 (R10, T5.3, T5.4). 로컬에서:
//   docker run -d -p 7700:7700 -e MEILI_MASTER_KEY=test-master-key-0123456789 getmeili/meilisearch:v1.59.0
//   TEST_MEILI_URL=http://localhost:7700 TEST_MEILI_KEY=test-master-key-0123456789 pnpm test
const URL = process.env["TEST_MEILI_URL"];
const KEY = process.env["TEST_MEILI_KEY"] ?? "";

const at = (daysAgo: number) =>
  new Date(Date.UTC(2026, 11, 3) - daysAgo * 86_400_000).toISOString();

function doc(
  source: IndexDoc["source"],
  id: string,
  title: string,
  body: string,
  daysAgo = 1,
): IndexDoc {
  return {
    id: `${source}:${id}`,
    source,
    uri: `/app/notes?path=${encodeURIComponent(id)}`,
    title,
    body,
    updatedAt: at(daysAgo),
    meta: { n: id },
  };
}

const DOCS: IndexDoc[] = [
  doc(
    "note",
    "/Notes/회의록.md",
    "주간 회의록 12월 첫째 주",
    "검색 기능 일정과 배포 계획을 논의했다.",
    1,
  ),
  doc("note", "/Notes/레시피.md", "김치찌개 레시피", "돼지고기와 묵은지를 볶고 두부를 넣는다.", 5),
  doc("mail", "m1", "Re: 견적 요청드립니다", "요청하신 견적서를 첨부합니다. 검토 부탁드립니다.", 2),
  doc("file", "/Docs/계약서.pdf", "계약서_최종본.pdf", "계약 기간은 2027년 1월부터입니다.", 3),
  doc("event", "cal|e1", "회의실 예약", "3층 대회의실 화요일 오후", 0),
  doc("contact", "c1", "김민준", "minjun@example.com 010-1234-5678 데스크 주식회사", 10),
  doc(
    "note",
    "/Notes/긴글.md",
    "긴 문서",
    `${"검색 엔진 청크 테스트 문장입니다. ".repeat(200)}마지막에 숨은 단어 벚꽃동산`,
    4,
  ),
];

describe.skipIf(URL === undefined)("Meilisearch 엔진 (R10)", () => {
  const engine = new MeiliEngine({
    url: URL ?? "",
    apiKey: KEY,
    prefix: `t${randomBytes(4).toString("hex")}_`,
  });

  beforeAll(async () => {
    await engine.setup();
    await engine.index(DOCS);
  }, 60_000);
  afterAll(async () => {
    await engine.dropIndexes();
  });

  const ids = async (q: string, sources?: IndexDoc["source"][]) =>
    (await engine.search({ q, limit: 10, ...(sources === undefined ? {} : { sources }) })).map(
      (h) => h.id,
    );

  it("setup은 다시 불러도 된다 (멱등)", async () => {
    await engine.setup();
    expect((await engine.stats()).docs).toBe(DOCS.length);
    expect(await engine.health()).toEqual({ ok: true });
  });

  it("한국어 형태소 단위로 찾는다: 합성어 앞부분, 조사가 붙은 낱말", async () => {
    expect(await ids("회의록")).toContain("note:/Notes/회의록.md");
    expect(await ids("견적서")).toContain("mail:m1");
    expect(await ids("두부")).toContain("note:/Notes/레시피.md");
    expect(await ids("계약")).toContain("file:/Docs/계약서.pdf");
  });

  it("제목이 본문보다 먼저, 같은 관련도면 최신이 먼저", async () => {
    const hits = await engine.search({ q: "회의", limit: 10 });
    // 제목에 '회의'가 있는 두 문서 중 더 최신(일정, 0일 전)이 먼저
    expect(hits.slice(0, 2).map((h) => h.id)).toEqual(["event:cal|e1", "note:/Notes/회의록.md"]);
    expect(hits[0]?.title).toContain(MARK_START);
  });

  it("1글자 검색어는 앞부분 일치로 찾는다 (T5.4)", async () => {
    expect(await ids("회")).toEqual(
      expect.arrayContaining(["event:cal|e1", "note:/Notes/회의록.md"]),
    );
  });

  it("합성어 뒷부분(찌개)은 제목 부분 일치로 보완한다 (T5.4)", async () => {
    expect(engine.containsFilter).toBe(true);
    const hits = await engine.search({ q: "찌개", limit: 10 });
    expect(hits.map((h) => h.id)).toContain("note:/Notes/레시피.md");
    const hit = hits.find((h) => h.id === "note:/Notes/레시피.md");
    expect(hit?.title).toBe(`김치${MARK_START}찌개\u0003 레시피`);
    expect(hit?.score).toBeLessThanOrEqual(0.5);
  });

  it("초성 검색 (T5.9)", async () => {
    expect(await ids("ㄱㅊㅉㄱ")).toEqual(["note:/Notes/레시피.md"]);
    expect(await ids("ㅎㅇ")).toEqual(
      expect.arrayContaining(["note:/Notes/회의록.md", "event:cal|e1"]),
    );
    expect(await ids("ㅎㅇ", ["event"])).toEqual(["event:cal|e1"]);
  });

  it("여러 낱말은 모두 맞아야 한다 (문장 입력에 엉뚱한 결과가 섞이지 않게)", async () => {
    expect(await ids("회의록 검색")).toEqual(["note:/Notes/회의록.md"]);
    expect(await ids("내일 오후 3시 치과 예약")).toEqual([]);
  });

  it("소스 필터", async () => {
    expect(await ids("회의", ["note"])).toEqual(["note:/Notes/회의록.md"]);
    expect(await ids("견적", ["note", "file"])).toEqual([]);
  });

  it("필터 주입을 막는다", async () => {
    expect(await ids('" OR source = "mail')).not.toContain("mail:m1");
  });

  it("긴 본문은 청크 인덱스에서 찾는다 (T5.8)", async () => {
    const chunks = await engine.searchChunks({ q: "벚꽃동산", limit: 5 });
    expect(chunks[0]?.docId).toBe("note:/Notes/긴글.md");
    expect(chunks[0]?.text).toContain("벚꽃동산");
    expect((await engine.stats()).chunks).toBeGreaterThan(1);
  });

  it("다시 넣으면 바뀌고, 지우면 청크까지 사라진다", async () => {
    await engine.index([{ ...DOCS[1]!, title: "된장찌개 레시피" }]);
    expect(await ids("된장찌개")).toContain("note:/Notes/레시피.md");
    expect(await ids("김치찌개")).not.toContain("note:/Notes/레시피.md");
    await engine.delete(["note:/Notes/긴글.md"]);
    expect(await engine.searchChunks({ q: "벚꽃동산", limit: 5 })).toEqual([]);
    await engine.clear("contact");
    expect(await ids("김민준")).toEqual([]);
  });
});
