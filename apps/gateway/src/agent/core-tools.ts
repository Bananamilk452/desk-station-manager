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

const searchInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("검색어 (키워드). 결과가 없으면 동의어/짧은 낱말로 다시 찾는다"),
  sources: z
    .array(z.enum(SOURCES))
    .max(6)
    .optional()
    .describe("찾을 곳 (file, note, mail, event, contact, task). 없으면 전부"),
  limit: z.number().int().min(1).max(20).default(8),
});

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
      "파일/메모/메일/일정/연락처를 키워드로 찾아 관련 본문 조각과 출처 링크(uri)를 돌려준다. 답변에 출처 링크를 붙인다",
    risk: "read",
    baseRisk: "read",
    untrusted: true,
    inputSchema: searchInput,
    source: "core",
    moduleId: null,
    execute: async (raw, ctx) => {
      const input = searchInput.parse(raw);
      const found = await search.chunks(input.query, {
        limit: input.limit,
        ...(input.sources === undefined ? {} : { sources: input.sources }),
      });
      // 🔒 AI 금지 폴더의 청크는 RAG 컨텍스트에 넣지 않는다
      const { kept: chunks, blocked } = await allowedOnly(
        found,
        (c) => parseDocId(c.docId),
        policy,
      );
      if (found.length > 0)
        return {
          via: "index",
          items: chunks.map((c) => ({
            source: c.source,
            title: c.title,
            uri: c.uri,
            text: c.text.slice(0, 2000),
          })),
          ...(blocked > 0 ? { aiBlockedCount: blocked } : {}),
        };
      // 인덱스가 비었거나 엔진이 없으면 소스별 검색(스니펫)으로 대신한다
      const wanted: Record<(typeof SOURCES)[number], string> = {
        file: "files",
        note: "notes",
        mail: "mail",
        event: "calendar",
        contact: "contacts",
        task: "tasks",
      };
      const ids = (input.sources ?? [...SOURCES]).map((s) => wanted[s]);
      const items: Array<{ source: string; title: string; uri: string; text: string }> = [];
      let blockedLive = 0;
      for (const s of search.sources().filter((x) => ids.includes(x.id))) {
        try {
          const r = await search.searchSource(s.id, input.query, {
            limit: input.limit,
            signal: ctx.signal,
          });
          const docSource = LIVE_SOURCE[s.id];
          const filtered = await allowedOnly(
            r.items,
            (it) => (docSource === undefined ? null : { source: docSource, externalId: it.id }),
            policy,
          );
          const kept = filtered.kept;
          blockedLive += filtered.blocked;
          for (const it of kept)
            items.push({
              source: s.id,
              title: stripMarks(it.title),
              uri: it.uri,
              text: stripMarks(it.snippet ?? ""),
            });
        } catch {
          // 한 소스 실패는 건너뛴다
        }
      }
      return {
        via: "live",
        items: items.slice(0, input.limit * 2),
        ...(blockedLive > 0 ? { aiBlockedCount: blockedLive } : {}),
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
