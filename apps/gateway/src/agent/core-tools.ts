import { parseDocId } from "@desk/search";
import { z } from "zod";
import type { AiPolicyService } from "../ai/policy.ts";
import type { SearchService } from "../search/service.ts";
import type { RunContext } from "./service.ts";
import { readSkillFile, type SkillCatalog } from "./skills.ts";
import type { AgentToolEntry } from "./tools.ts";

// 코어 에이전트 도구: search(키워드 RAG, T6.25), load_skill / read_skill_file (T6.37)

const SOURCES = ["file", "note", "mail", "event", "contact", "task"] as const;

/** 검색 결과의 하이라이트 표시(\u0002 … \u0003)를 뗀다 (스포트라이트 화면용) */
// oxlint-disable-next-line no-control-regex
const stripMarks = (s: string) => s.replace(/[\u0002\u0003]/g, "");

const keyword = z.string().trim().min(1).max(300);
const searchInput = z
  .object({
    query: keyword.optional().describe("검색어 (키워드)"),
    queries: z
      .array(keyword)
      .min(1)
      .max(5)
      .optional()
      .describe("검색어 여러 개를 한 번에 (동의어, 영어/한국어, 짧은 낱말). 결과를 합쳐 돌려준다"),
    sources: z
      .array(z.enum(SOURCES))
      .max(6)
      .optional()
      .describe("찾을 곳 (file, note, mail, event, contact, task). 없으면 전부"),
    limit: z.number().int().min(1).max(20).default(8).describe("검색어 하나당 결과 수"),
  })
  .refine((v) => v.query !== undefined || v.queries !== undefined, {
    message: "query나 queries 중 하나는 있어야 합니다",
  });

/** 검색어 목록 (중복 제거, 최대 5개) */
export function searchQueries(input: {
  query?: string | undefined;
  queries?: string[] | undefined;
}): string[] {
  const all = [...(input.query === undefined ? [] : [input.query]), ...(input.queries ?? [])];
  return [...new Set(all.map((q) => q.trim()).filter((q) => q !== ""))].slice(0, 5);
}

/** 검색 결과 하나의 날짜/메타데이터 (T15.13). 짧은 글자/숫자/참거짓만, 키 8개까지 */
export function compactMeta(
  updatedAt: string | undefined,
  meta: Record<string, unknown> | undefined,
): { date?: string; meta?: Record<string, string | number | boolean> } {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (Object.keys(out).length >= 8) break;
    if (typeof v === "string" && v !== "") out[k] = v.slice(0, 200);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      // 메일 보낸 사람 { name, address }
      const o = Object.fromEntries(Object.entries(v));
      const s = [o["name"], o["address"]].filter((x) => typeof x === "string" && x !== "");
      if (s.length > 0) out[k] = s.join(" ").slice(0, 200);
    }
  }
  return {
    ...(updatedAt === undefined || updatedAt === "" ? {} : { date: updatedAt.slice(0, 10) }),
    ...(Object.keys(out).length === 0 ? {} : { meta: out }),
  };
}

interface SearchToolItem {
  source: string;
  title: string;
  uri: string;
  text: string;
  date?: string;
  meta?: Record<string, string | number | boolean>;
}

/** 검색어별 결과를 번갈아 합친다. 같은 문서는 처음 나온 것만 (청크는 문서당 2개까지) */
export function mergeResults(
  perQuery: Array<Array<SearchToolItem & { key: string; doc: string; score: number }>>,
  max: number,
): SearchToolItem[] {
  const seen = new Set<string>();
  const perDoc = new Map<string, number>();
  const out: SearchToolItem[] = [];
  const longest = Math.max(0, ...perQuery.map((r) => r.length));
  for (let i = 0; i < longest && out.length < max; i++) {
    for (const list of perQuery) {
      const it = list[i];
      if (it === undefined || seen.has(it.key)) continue;
      const n = perDoc.get(it.doc) ?? 0;
      if (n >= 2) continue;
      seen.add(it.key);
      perDoc.set(it.doc, n + 1);
      const { key: _key, doc: _doc, score: _score, ...item } = it;
      out.push(item);
      if (out.length >= max) break;
    }
  }
  return out;
}

/** 검색 결과를 AI 금지 폴더로 거른다 (T10.18). 걸러낸 개수만 알린다 */
async function allowedOnly<T>(
  items: T[],
  key: (x: T) => { source: string; externalId: string } | null,
  policy: Pick<AiPolicyService, "checkDoc">,
): Promise<{ kept: T[]; blocked: number }> {
  const kept: T[] = [];
  let blocked = 0;
  for (const it of items) {
    const k = key(it);
    if (k === null || (await policy.checkDoc(k.source, k.externalId))) kept.push(it);
    else blocked++;
  }
  return { kept, blocked };
}

const LIVE_SOURCE: Record<string, string> = { files: "file", notes: "note", mail: "mail" };

export function searchTool(
  search: SearchService,
  policy: Pick<AiPolicyService, "checkDoc">,
): AgentToolEntry {
  return {
    name: "search",
    description:
      "파일/메모/메일/일정/연락처/할 일을 키워드로 찾아 관련 본문 조각, 날짜, 출처 링크(uri)를 돌려준다. 다른 표현이 있을 만하면 queries로 여러 검색어를 한 번에 준다. 답변에 출처 링크를 붙인다",
    risk: "read",
    baseRisk: "read",
    untrusted: true,
    inputSchema: searchInput,
    source: "core",
    moduleId: null,
    execute: async (raw, ctx) => {
      const input = searchInput.parse(raw);
      const queries = searchQueries(input);
      const wanted: Record<(typeof SOURCES)[number], string> = {
        file: "files",
        note: "notes",
        mail: "mail",
        event: "calendar",
        contact: "contacts",
        task: "tasks",
      };
      const ids = (input.sources ?? [...SOURCES]).map((s) => wanted[s]);
      const targets = search.sources().filter((x) => ids.includes(x.id));
      let blocked = 0;

      // 검색어 하나: 긴 본문 청크(RAG) + 문서 검색(짧은 문서, 제목, 메타데이터)을 함께 찾는다.
      // 청크가 있는 문서는 청크를, 없으면 문서 스니펫을 쓴다 (T15.12)
      const one = async (q: string) => {
        const [found, perSource] = await Promise.all([
          search.chunks(q, {
            limit: input.limit,
            ...(input.sources === undefined ? {} : { sources: input.sources }),
          }),
          Promise.all(
            targets.map(async (s) => {
              try {
                return {
                  s,
                  r: await search.searchSource(s.id, q, { limit: input.limit, signal: ctx.signal }),
                };
              } catch {
                // 한 소스 실패는 건너뛴다
                return null;
              }
            }),
          ),
        ]);
        // 🔒 AI 금지 폴더의 청크/문서는 RAG 컨텍스트에 넣지 않는다
        const chunks = await allowedOnly(found, (c) => parseDocId(c.docId), policy);
        blocked += chunks.blocked;
        const items: Array<SearchToolItem & { key: string; doc: string; score: number }> =
          chunks.kept.map((c) => ({
            key: `${c.docId}#${c.n}`,
            doc: c.uri,
            score: c.score,
            source: c.source,
            title: c.title,
            uri: c.uri,
            text: c.text.slice(0, 2000),
            ...compactMeta(c.updatedAt, c.meta),
          }));
        const chunkDocs = new Set(items.map((i) => i.uri));
        for (const hit of perSource) {
          if (hit === null) continue;
          const docSource = LIVE_SOURCE[hit.s.id];
          const filtered = await allowedOnly(
            hit.r.items,
            (it) => (docSource === undefined ? null : { source: docSource, externalId: it.id }),
            policy,
          );
          blocked += filtered.blocked;
          for (const it of filtered.kept) {
            if (chunkDocs.has(it.uri)) continue;
            items.push({
              key: it.uri,
              doc: it.uri,
              score: it.score ?? 0,
              source: hit.s.id,
              title: stripMarks(it.title),
              uri: it.uri,
              text: stripMarks(it.snippet ?? ""),
              ...compactMeta(it.updatedAt, it.meta),
            });
          }
        }
        return items.toSorted((a, b) => b.score - a.score);
      };

      const perQuery = await Promise.all(queries.map(one));
      const items = mergeResults(perQuery, Math.min(30, input.limit * Math.max(2, queries.length)));
      return {
        items,
        ...(items.length === 0
          ? { hint: "결과가 없다. 동의어, 다른 언어, 더 짧은 낱말로 queries를 다시 준다" }
          : {}),
        ...(blocked > 0 ? { aiBlockedCount: blocked } : {}),
      };
    },
  };
}

const loadInput = z.object({ name: z.string().min(1).max(64) });
const fileInput = z.object({
  name: z.string().min(1).max(64),
  path: z.string().min(1).max(512).describe("스킬 안의 경로 (references/... 또는 assets/...)"),
});

/** 스킬 도구. run 시작 시 고정한 목록(ctx.skills)에 있는 스킬만 연다 */
export function skillTools(
  catalog: () => Promise<SkillCatalog>,
  ctx: RunContext,
): AgentToolEntry[] {
  if (ctx.skills.length === 0) return [];
  const allowed = new Set(ctx.skills.map((s) => s.name));
  const find = async (name: string) => {
    if (!allowed.has(name)) throw new Error(`켜진 스킬이 아닙니다: ${name}`);
    const s = (await catalog()).skills.find((x) => x.name === name);
    if (s === undefined) throw new Error(`스킬을 찾을 수 없습니다: ${name}`);
    return s;
  };
  return [
    {
      name: "load_skill",
      description: "스킬 본문(절차/규칙)을 읽는다. 시스템 프롬프트의 스킬 목록에 있는 이름만",
      risk: "read",
      baseRisk: "read",
      untrusted: false,
      inputSchema: loadInput,
      source: "core",
      moduleId: null,
      execute: async (raw) => {
        const s = await find(loadInput.parse(raw).name);
        return {
          name: s.name,
          body: s.body,
          files: s.files,
          // 실행은 run_skill_script(승인 + 본인 확인)로만 (T7.14)
          ...(s.scripts.length === 0 ? {} : { scripts: s.scripts }),
        };
      },
    },
    {
      name: "read_skill_file",
      description: "스킬의 부속 파일(references/, assets/)을 읽는다",
      risk: "read",
      baseRisk: "read",
      untrusted: false,
      inputSchema: fileInput,
      source: "core",
      moduleId: null,
      execute: async (raw) => {
        const input = fileInput.parse(raw);
        const s = await find(input.name);
        return { name: s.name, path: input.path, content: await readSkillFile(s, input.path) };
      },
    },
  ];
}
