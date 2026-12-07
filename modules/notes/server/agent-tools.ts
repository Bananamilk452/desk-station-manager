import path from "node:path";
import { checkAiPath } from "@desk/module-files/ai-policy";
import { validateNewName } from "@desk/module-files/shared/paths";
import { aiBlockedResult, type AgentToolDef, type ModuleContext } from "@desk/module-sdk/server";
import { unifiedDiff } from "@desk/shared";
import { z } from "zod";
import { MAX_NOTE_BYTES, NOTE_EXT, type Vault, vaultVirtual } from "./vault.ts";

// notes 에이전트 도구 (T6.31, ADR 029). 쓰기는 보호 폴더(`/.agent/` 등) 금지, update_note는 read_note의 etag가
// 디스크와 다르면 실패한다(사용자가 그사이 고친 내용을 덮지 않는다).

const MAX_READ_CHARS = 60_000;

const notePath = z
  .string()
  .min(1)
  .max(1024)
  .describe("볼트(/Notes) 기준 경로 (예: 회의/12월.md). /로 시작하면 파일 볼륨 절대 경로");

const readInput = z.object({ path: notePath });
const createInput = z.object({
  path: notePath,
  content: z.string().max(MAX_NOTE_BYTES),
});
const updateInput = z
  .object({
    path: notePath,
    etag: z.string().min(1).max(64).describe("read_note 결과의 etag"),
    content: z.string().max(MAX_NOTE_BYTES).optional().describe("전체 교체할 새 내용"),
    edits: z
      .array(z.object({ find: z.string().min(1).max(20_000), replace: z.string().max(200_000) }))
      .max(20)
      .optional()
      .describe("부분 교체 (find는 본문에 정확히 한 번 나와야 한다)"),
  })
  .refine((v) => (v.content === undefined) !== (v.edits === undefined), {
    message: "content와 edits 중 하나만 주세요",
  });

const appendInput = z.object({
  path: notePath,
  text: z.string().min(1).max(200_000).describe("끝에 덧붙일 내용 (마크다운)"),
  createIfMissing: z.boolean().default(true).describe("메모가 없으면 새로 만든다"),
});

type Settings = { vaultPath: string };

/** 덧붙인 결과: 기존 내용 끝에 빈 줄 하나를 두고 붙인다 */
export function appendText(before: string, text: string): string {
  if (before === "") return text.endsWith("\n") ? text : `${text}\n`;
  const base = before.endsWith("\n") ? before : `${before}\n`;
  const body = text.endsWith("\n") ? text : `${text}\n`;
  return `${base}\n${body}`;
}

export function applyEdits(
  content: string,
  edits: Array<{ find: string; replace: string }>,
): string {
  let out = content;
  for (const e of edits) {
    const first = out.indexOf(e.find);
    if (first < 0) throw new Error(`바꿀 부분을 찾지 못했습니다: ${e.find.slice(0, 60)}`);
    if (out.indexOf(e.find, first + 1) >= 0)
      throw new Error(`바꿀 부분이 여러 번 나옵니다. 더 길게 지정하세요: ${e.find.slice(0, 60)}`);
    out = out.slice(0, first) + e.replace + out.slice(first + e.find.length);
  }
  return out;
}

const link = (s: Settings, rel: string) =>
  `/app/notes?path=${encodeURIComponent(vaultVirtual(s.vaultPath, rel))}`;

function checkNewPath(rel: string) {
  if (!NOTE_EXT.test(rel)) throw new Error("메모 경로는 .md로 끝나야 합니다");
  validateNewName(path.posix.basename(rel));
}

export function notesAgentTools(
  ctx: ModuleContext,
  vault: Vault,
  settings: () => Promise<Settings>,
): AgentToolDef[] {
  const nextContent = async (s: Settings, input: z.infer<typeof updateInput>) => {
    const cur = await vault.read(s.vaultPath, input.path);
    if (cur.etag !== input.etag)
      throw new Error("메모가 그사이 바뀌었습니다. read_note로 다시 읽은 뒤 고치세요");
    const next = input.content ?? applyEdits(cur.content, input.edits ?? []);
    return { before: cur.content, next };
  };

  const readNote: AgentToolDef<typeof readInput> = {
    name: "read_note",
    description: "메모(.md) 내용을 읽는다. 고칠 때 쓰는 etag도 돌려준다",
    risk: "read",
    untrusted: true,
    input: readInput,
    execute: async (input) => {
      const s = await settings();
      // 🔒 T10.18: AI 금지 폴더의 메모는 내용을 읽지 않는다
      const virtual = vaultVirtual(s.vaultPath, input.path);
      if (!(await checkAiPath(ctx, vault.root, virtual, "note")).allowed)
        return { path: input.path, ...aiBlockedResult("메모") };
      const n = await vault.read(s.vaultPath, input.path);
      const content =
        n.content.length > MAX_READ_CHARS
          ? `${n.content.slice(0, MAX_READ_CHARS)}\n…(잘림)`
          : n.content;
      return { path: input.path, etag: n.etag, content, link: link(s, input.path) };
    },
  };

  const createNote: AgentToolDef<typeof createInput> = {
    name: "create_note",
    description: "새 메모(.md)를 만든다. 같은 경로에 이미 있으면 실패한다",
    risk: "write",
    input: createInput,
    preview: async (input) => {
      const s = await settings();
      checkNewPath(input.path);
      return {
        title: "메모 만들기",
        fields: [{ label: "경로", value: vaultVirtual(s.vaultPath, input.path) }],
        diff: unifiedDiff("", input.content, { fromLabel: "/dev/null", toLabel: input.path }),
      };
    },
    execute: async (input, tctx) => {
      const s = await settings();
      checkNewPath(input.path);
      const res = await vault.write(s.vaultPath, input.path, input.content, null, {
        agentWrite: true,
      });
      const source = tctx.actor === "automation" ? "automation" : "agent";
      await ctx.versions
        .capture(vaultVirtual(s.vaultPath, input.path), { source, phase: "after" })
        .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
      void ctx.search
        .changed("note", [vaultVirtual(s.vaultPath, input.path)])
        .catch(() => undefined);
      await ctx.audit({ action: "agent.create", target: vaultVirtual(s.vaultPath, input.path) });
      return { path: input.path, etag: res.etag, link: link(s, input.path) };
    },
  };

  const updateNote: AgentToolDef<typeof updateInput> = {
    name: "update_note",
    description:
      "메모를 고친다. read_note의 etag가 필요하다. content로 전체를 바꾸거나 edits로 일부를 바꾼다",
    risk: "write",
    input: updateInput,
    preview: async (input) => {
      const s = await settings();
      const { before, next } = await nextContent(s, input);
      return {
        title: "메모 고치기",
        fields: [{ label: "경로", value: vaultVirtual(s.vaultPath, input.path) }],
        diff: unifiedDiff(before, next, { fromLabel: input.path, toLabel: input.path }),
      };
    },
    execute: async (input, tctx) => {
      const s = await settings();
      const { next } = await nextContent(s, input);
      const virtual = vaultVirtual(s.vaultPath, input.path);
      const source = tctx.actor === "automation" ? "automation" : "agent";
      // 🔒 T11.5: 쓰기 직전 스냅샷. 실패하면 쓰지 않는다 (ADR 047)
      await ctx.versions.capture(virtual, { source, phase: "before" });
      const res = await vault.write(s.vaultPath, input.path, next, input.etag, {
        agentWrite: true,
      });
      await ctx.versions
        .capture(virtual, { source, phase: "after" })
        .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
      void ctx.search
        .changed("note", [vaultVirtual(s.vaultPath, input.path)])
        .catch(() => undefined);
      await ctx.audit({ action: "agent.update", target: vaultVirtual(s.vaultPath, input.path) });
      return { path: input.path, etag: res.etag, link: link(s, input.path) };
    },
  };

  /** 덧붙이기 전 내용 (없으면 null) */
  const current = async (s: Settings, rel: string) => {
    const etag = await vault.currentEtag(s.vaultPath, rel);
    if (etag === null) return null;
    return vault.read(s.vaultPath, rel);
  };

  const appendNote: AgentToolDef<typeof appendInput> = {
    name: "append_note",
    description: "메모 끝에 내용을 덧붙인다 (일지, 브리핑 기록). 없으면 새로 만든다",
    risk: "write",
    input: appendInput,
    preview: async (input) => {
      const s = await settings();
      checkNewPath(input.path);
      const cur = await current(s, input.path);
      if (cur === null && !input.createIfMissing) throw new Error("메모가 없습니다");
      const before = cur?.content ?? "";
      return {
        title: cur === null ? "메모 만들기" : "메모에 덧붙이기",
        fields: [{ label: "경로", value: vaultVirtual(s.vaultPath, input.path) }],
        diff: unifiedDiff(before, appendText(before, input.text), {
          fromLabel: cur === null ? "/dev/null" : input.path,
          toLabel: input.path,
        }),
      };
    },
    execute: async (input, tctx) => {
      const s = await settings();
      checkNewPath(input.path);
      const source = tctx.actor === "automation" ? "automation" : "agent";
      const virtual = vaultVirtual(s.vaultPath, input.path);
      const cur = await current(s, input.path);
      if (cur === null && !input.createIfMissing) throw new Error("메모가 없습니다");
      // 🔒 쓰기 직전 스냅샷. 실패하면 쓰지 않는다 (ADR 047)
      if (cur !== null) await ctx.versions.capture(virtual, { source, phase: "before" });
      const res = await vault.write(
        s.vaultPath,
        input.path,
        appendText(cur?.content ?? "", input.text),
        cur?.etag ?? null,
        { agentWrite: true },
      );
      await ctx.versions
        .capture(virtual, { source, phase: "after" })
        .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
      void ctx.search.changed("note", [virtual]).catch(() => undefined);
      await ctx.audit({ action: `${source}.append`, target: virtual });
      return { path: input.path, etag: res.etag, created: cur === null, link: link(s, input.path) };
    },
  };

  return [readNote, createNote, updateNote, appendNote] as AgentToolDef[];
}
