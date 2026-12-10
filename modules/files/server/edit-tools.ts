import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  aiBlockedResult,
  type AgentToolContext,
  type AgentToolDef,
  type ModuleContext,
} from "@desk/module-sdk/server";
import { unifiedDiff } from "@desk/shared";
import { z } from "zod";
import { etagOf, isReadableText } from "./agent-tools.ts";
import { checkAiPath } from "./ai-policy.ts";
import { formatBytes } from "../shared/kinds.ts";
import {
  baseName,
  isSameOrInside,
  joinPath,
  normalizeVirtualPath,
  parentPath,
  RESERVED_DIR,
  validateNewName,
} from "../shared/paths.ts";
import { measure } from "./fs-utils.ts";
import { resolveSafePath, type ResolvedPath } from "./safe-path.ts";
import type { Trash } from "./trash.ts";

// files 에이전트 편집 도구 (T6.62~T6.64, ADR 062) 🔒
// - write_file, edit_file: UTF-8 텍스트 파일만. 기존 파일은 read_file의 etag가 디스크와 같아야 바꾼다(update_note와 같은 규칙).
//   바꾸기 직전 버전 스냅샷을 남기고, 실패하면 쓰지 않는다 (ADR 047).
// - create_folder, move_file: write. 대상이 이미 있으면 실패한다 (덮어쓰기 없음).
// - delete_file: destructive. 영구 삭제는 하지 않고 휴지통으로 옮긴다.
// - 모든 경로는 resolveSafePath(agentWrite)로 검증한다: 보호 폴더(`/.agent/`, `.desk`)는 원본/대상 모두 금지.
//   AI 금지 폴더(T10.18)는 원본/대상 모두 aiBlocked를 돌려준다.
// - 승인 직전에 미리보기를 다시 만들어 비교하므로(ADR 035) 미리보기는 디스크 상태만으로 결정되어야 한다.

export const MAX_WRITE_BYTES = 1_000_000;
const MAX_DELETE = 50;

const filePath = z.string().min(1).max(4096);
const etag = z.string().min(1).max(64);

const writeInput = z.object({
  path: filePath.describe("저장할 텍스트 파일 경로 (예: /Docs/todo.txt). 없는 상위 폴더는 만든다"),
  content: z.string().max(MAX_WRITE_BYTES).describe("파일 전체 내용 (UTF-8 텍스트)"),
  overwrite: z
    .boolean()
    .default(false)
    .describe("true면 이미 있는 파일을 바꾼다. read_file 결과의 etag가 필요하다"),
  etag: etag.optional().describe("덮어쓸 때 read_file 결과의 etag"),
});
const editInput = z.object({
  path: filePath.describe("고칠 텍스트 파일 경로"),
  etag: etag.describe("read_file 결과의 etag"),
  edits: z
    .array(z.object({ find: z.string().min(1).max(20_000), replace: z.string().max(200_000) }))
    .min(1)
    .max(20)
    .describe("부분 교체 목록. find는 파일에 정확히 한 번 나와야 한다"),
});
const folderInput = z.object({
  path: filePath.describe("만들 폴더 경로 (예: /Archive/2026). 없는 상위 폴더도 만든다"),
});
const moveInput = z.object({
  from: filePath.describe("옮기거나 이름을 바꿀 파일/폴더 경로"),
  to: filePath.describe(
    "새 경로 (예: /Archive/a.txt, 이름 바꾸기는 /Docs/새이름.txt). 이미 있는 폴더를 주면 그 안으로 옮긴다",
  ),
});
const deleteInput = z.object({
  paths: z
    .array(filePath)
    .min(1)
    .max(MAX_DELETE)
    .describe("휴지통으로 옮길 파일/폴더 경로 (사용자가 휴지통에서 되돌릴 수 있다)"),
});

export interface EditToolsDeps {
  root: string;
  trash: Pick<Trash, "put">;
}

/** 부분 교체. find는 정확히 한 번 나와야 한다 (notes `applyEdits`와 같은 규칙) */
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

function checkTextTarget(virtual: string) {
  if (!isReadableText(virtual))
    throw new Error(
      "텍스트 파일(.txt, .md, .csv, 코드 등)만 쓸 수 있습니다. 문서는 create_document나 docx_edit 등을 쓰세요",
    );
}

function checkContent(content: string) {
  if (content.includes("\u0000")) throw new Error("내용에 NUL 문자를 쓸 수 없습니다");
  if (Buffer.byteLength(content) > MAX_WRITE_BYTES)
    throw new Error("내용이 너무 깁니다 (1MB 초과)");
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** 고칠 텍스트 파일을 읽는다. UTF-8이 아니면 거부한다 (다시 쓰면 깨지므로) */
async function readText(r: ResolvedPath) {
  const s = await stat(r.real);
  if (!s.isFile()) throw new Error(`파일이 아닙니다: ${r.virtual}`);
  if (s.size > MAX_WRITE_BYTES) throw new Error("파일이 너무 큽니다 (1MB 초과)");
  const buf = await readFile(r.real);
  if (buf.includes(0)) throw new Error("바이너리 파일은 고칠 수 없습니다");
  let content: string;
  try {
    content = utf8.decode(buf);
  } catch {
    throw new Error("UTF-8 텍스트가 아닌 파일은 고칠 수 없습니다");
  }
  return { content, etag: etagOf(buf), mode: s.mode & 0o777 };
}

/**
 * 폴더 경로의 없는 구간을 찾는다(create면 만든다). 새로 만드는 이름은 validateNewName을 통과해야 하고,
 * 구간마다 보호 폴더 검사를 한다. 만들(만든) 폴더의 가상 경로 목록을 돌려준다.
 */
async function prepareDir(root: string, dir: string, create: boolean): Promise<string[]> {
  const segs = normalizeVirtualPath(dir).split("/").filter(Boolean);
  const missing: string[] = [];
  let cur = "/";
  for (const seg of segs) {
    cur = joinPath(cur, seg);
    const r = await resolveSafePath(root, cur, { agentWrite: true });
    if (missing.length === 0 && r.exists) {
      if (!(await stat(r.real)).isDirectory()) throw new Error(`폴더가 아닙니다: ${r.virtual}`);
      continue;
    }
    validateNewName(seg);
    if (create) await mkdir(r.real);
    missing.push(r.virtual);
  }
  return missing;
}

/** 기존 파일을 같은 볼륨의 임시 파일에 쓴 뒤 rename으로 바꿔 끼운다 (중간 상태가 SMB에 보이지 않는다) */
async function replaceFile(root: string, real: string, content: string, mode: number) {
  const tmpDir = path.join(root, RESERVED_DIR, "tmp");
  await mkdir(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, `${randomUUID()}.tmp`);
  await writeFile(tmp, content, { encoding: "utf8", flag: "wx" });
  try {
    await chmod(tmp, mode).catch(() => undefined);
    await rename(tmp, real);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

function sourceOf(tctx: AgentToolContext): "agent" | "automation" {
  return tctx.actor === "automation" ? "automation" : "agent";
}

const link = (dir: string) => `/app/files?path=${encodeURIComponent(dir)}`;

export function filesEditTools(ctx: ModuleContext, deps: EditToolsDeps): AgentToolDef[] {
  const { root } = deps;

  /** AI 금지 폴더면 첫 번째로 걸린 경로 */
  const blocked = async (paths: string[]): Promise<string | null> => {
    for (const p of paths) if (!(await checkAiPath(ctx, root, p)).allowed) return p;
    return null;
  };
  const changed = (dirs: string[]) => {
    ctx.publish("changed", { dirs: [...new Set(dirs)], paths: [] });
  };
  const afterWrite = async (virtual: string, tctx: AgentToolContext) => {
    await ctx.versions
      .capture(virtual, { source: sourceOf(tctx), phase: "after" })
      .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
    await ctx.search.changed("file", [virtual]).catch(() => undefined);
    changed([parentPath(virtual)]);
  };

  // ── write_file ──
  const planWrite = async (input: z.infer<typeof writeInput>) => {
    const target = await resolveSafePath(root, input.path, { agentWrite: true });
    if (target.virtual === "/") throw new Error("파일 경로가 아닙니다");
    checkTextTarget(target.virtual);
    checkContent(input.content);
    if (!target.exists) {
      validateNewName(baseName(target.virtual));
      return {
        target,
        current: null,
        newDirs: await prepareDir(root, parentPath(target.virtual), false),
      };
    }
    if (!input.overwrite)
      throw new Error(
        "같은 경로에 파일이 이미 있습니다. 바꾸려면 read_file로 읽은 뒤 overwrite와 etag를 주거나 edit_file을 쓰세요",
      );
    if (input.etag === undefined) throw new Error("덮어쓰려면 read_file 결과의 etag가 필요합니다");
    const current = await readText(target);
    if (current.etag !== input.etag)
      throw new Error("파일이 그사이 바뀌었습니다. read_file로 다시 읽은 뒤 고치세요");
    return { target, current, newDirs: [] };
  };

  const writeFileTool: AgentToolDef<typeof writeInput> = {
    name: "write_file",
    description:
      "텍스트 파일(.txt, .md, .csv, 코드 등)을 새로 만들거나 전체 내용을 바꾼다. 기존 파일을 바꾸려면 overwrite와 read_file의 etag가 필요하다. 일부만 고칠 때는 edit_file",
    risk: "write",
    input: writeInput,
    preview: async (input) => {
      const p = await planWrite(input);
      return {
        title: p.current === null ? "파일 만들기" : "파일 내용 바꾸기",
        summary:
          p.current === null
            ? "새 텍스트 파일을 만듭니다."
            : "파일 전체를 바꿉니다. 바꾸기 전 내용은 버전 기록에 남습니다.",
        fields: [
          { label: "경로", value: p.target.virtual },
          ...(p.newDirs.length === 0 ? [] : [{ label: "새 폴더", value: p.newDirs.join(", ") }]),
        ],
        diff: unifiedDiff(p.current?.content ?? "", input.content, {
          fromLabel: p.current === null ? "/dev/null" : p.target.virtual,
          toLabel: p.target.virtual,
        }),
      };
    },
    execute: async (input, tctx) => {
      if ((await blocked([input.path])) !== null)
        return { path: input.path, ...aiBlockedResult("파일") };
      const p = await planWrite(input);
      const v = p.target.virtual;
      if (p.current === null) {
        await prepareDir(root, parentPath(v), true);
        await writeFile(p.target.real, input.content, { encoding: "utf8", flag: "wx" });
      } else {
        // 🔒 T11.5: 바꾸기 직전 스냅샷. 실패하면 쓰지 않는다 (ADR 047)
        await ctx.versions.capture(v, { source: sourceOf(tctx), phase: "before" });
        await replaceFile(root, p.target.real, input.content, p.current.mode);
      }
      await afterWrite(v, tctx);
      await ctx.audit({
        action: p.current === null ? "agent.file.create" : "agent.file.overwrite",
        target: v,
      });
      return {
        path: v,
        etag: etagOf(input.content),
        created: p.current === null,
        link: link(parentPath(v)),
      };
    },
  };

  // ── edit_file ──
  const planEdit = async (input: z.infer<typeof editInput>) => {
    const target = await resolveSafePath(root, input.path, { mustExist: true, agentWrite: true });
    checkTextTarget(target.virtual);
    const current = await readText(target);
    if (current.etag !== input.etag)
      throw new Error("파일이 그사이 바뀌었습니다. read_file로 다시 읽은 뒤 고치세요");
    const next = applyEdits(current.content, input.edits);
    if (next === current.content) throw new Error("바뀌는 내용이 없습니다");
    checkContent(next);
    return { target, current, next };
  };

  const editFileTool: AgentToolDef<typeof editInput> = {
    name: "edit_file",
    description:
      "텍스트 파일의 일부를 찾아 바꾼다. read_file의 etag가 필요하다. find는 파일에 정확히 한 번 나와야 한다",
    risk: "write",
    input: editInput,
    preview: async (input) => {
      const p = await planEdit(input);
      return {
        title: "파일 고치기",
        summary: "바꾸기 전 내용은 버전 기록에 남습니다.",
        fields: [{ label: "경로", value: p.target.virtual }],
        diff: unifiedDiff(p.current.content, p.next, {
          fromLabel: p.target.virtual,
          toLabel: p.target.virtual,
        }),
      };
    },
    execute: async (input, tctx) => {
      if ((await blocked([input.path])) !== null)
        return { path: input.path, ...aiBlockedResult("파일") };
      const p = await planEdit(input);
      const v = p.target.virtual;
      // 🔒 T11.5: 바꾸기 직전 스냅샷. 실패하면 쓰지 않는다 (ADR 047)
      await ctx.versions.capture(v, { source: sourceOf(tctx), phase: "before" });
      await replaceFile(root, p.target.real, p.next, p.current.mode);
      await afterWrite(v, tctx);
      await ctx.audit({ action: "agent.file.edit", target: v });
      return { path: v, etag: etagOf(p.next), link: link(parentPath(v)) };
    },
  };

  // ── create_folder ──
  const createFolderTool: AgentToolDef<typeof folderInput> = {
    name: "create_folder",
    description: "폴더를 만든다. 없는 상위 폴더도 만들고, 이미 있으면 그대로 둔다",
    risk: "write",
    input: folderInput,
    preview: async (input) => {
      const dirs = await prepareDir(root, input.path, false);
      return {
        title: "폴더 만들기",
        fields: [
          { label: "경로", value: normalizeVirtualPath(input.path) },
          { label: "새 폴더", value: dirs.length === 0 ? "(이미 있음)" : dirs.join(", ") },
        ],
      };
    },
    execute: async (input) => {
      const v = normalizeVirtualPath(input.path);
      if ((await blocked([v])) !== null) return { path: v, ...aiBlockedResult("폴더") };
      const created = await prepareDir(root, v, true);
      if (created.length > 0) {
        changed([parentPath(created[0] ?? v)]);
        await ctx.audit({ action: "agent.folder.create", target: v });
      }
      return { path: v, created, link: link(v) };
    },
  };

  // ── move_file ──
  const planMove = async (input: z.infer<typeof moveInput>) => {
    const src = await resolveSafePath(root, input.from, {
      mustExist: true,
      follow: false,
      agentWrite: true,
    });
    if (src.virtual === "/") throw new Error("루트는 옮길 수 없습니다");
    const srcStat = await lstat(src.real);
    let destVirtual = normalizeVirtualPath(input.to);
    const asDir = await resolveSafePath(root, destVirtual, { agentWrite: true });
    if (asDir.exists && (await stat(asDir.real)).isDirectory()) {
      const ds = await lstat(asDir.real);
      // 대소문자만 바꾸는 이름 변경(대소문자 무시 파일 시스템)은 같은 항목이다
      if (ds.ino !== srcStat.ino || ds.dev !== srcStat.dev)
        destVirtual = joinPath(asDir.virtual, baseName(src.virtual));
    }
    const dest = await resolveSafePath(root, destVirtual, { follow: false, agentWrite: true });
    if (dest.virtual === "/") throw new Error("루트로 옮길 수 없습니다");
    if (dest.virtual === src.virtual) throw new Error("원래 경로와 같습니다");
    validateNewName(baseName(dest.virtual));
    if (isSameOrInside(src.virtual, dest.virtual))
      throw new Error(`'${baseName(src.virtual)}'을(를) 자기 안으로 옮길 수 없습니다`);
    if (dest.exists) {
      const ds = await lstat(dest.real);
      if (ds.ino !== srcStat.ino || ds.dev !== srcStat.dev)
        throw new Error(`이미 있는 경로입니다: ${dest.virtual}. 다른 이름을 쓰세요`);
    }
    const newDirs = await prepareDir(root, parentPath(dest.virtual), false);
    return { src, dest, isDir: srcStat.isDirectory(), newDirs };
  };

  const moveFileTool: AgentToolDef<typeof moveInput> = {
    name: "move_file",
    description:
      "파일이나 폴더를 옮기거나 이름을 바꾼다. 대상 경로에 이미 무언가 있으면 실패한다 (덮어쓰지 않는다)",
    risk: "write",
    input: moveInput,
    preview: async (input) => {
      const p = await planMove(input);
      const sameDir = parentPath(p.src.virtual) === parentPath(p.dest.virtual);
      return {
        title: `${p.isDir ? "폴더" : "파일"} ${sameDir ? "이름 바꾸기" : "옮기기"}`,
        fields: [
          { label: "원래 경로", value: p.src.virtual },
          { label: "새 경로", value: p.dest.virtual },
          ...(p.newDirs.length === 0 ? [] : [{ label: "새 폴더", value: p.newDirs.join(", ") }]),
        ],
      };
    },
    execute: async (input) => {
      const p = await planMove(input);
      if ((await blocked([p.src.virtual, p.dest.virtual])) !== null)
        return { from: input.from, to: input.to, ...aiBlockedResult("파일") };
      await prepareDir(root, parentPath(p.dest.virtual), true);
      await rename(p.src.real, p.dest.real);
      await ctx.versions
        .moved(p.src.virtual, p.dest.virtual)
        .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version move failed"));
      await ctx.audit({
        action: "agent.file.move",
        target: p.src.virtual,
        meta: { to: p.dest.virtual },
      });
      changed([parentPath(p.src.virtual), parentPath(p.dest.virtual)]);
      return { from: p.src.virtual, to: p.dest.virtual, link: link(parentPath(p.dest.virtual)) };
    },
  };

  // ── delete_file ──
  const planDelete = async (input: z.infer<typeof deleteInput>) => {
    const resolved: ResolvedPath[] = [];
    for (const p of input.paths) {
      const r = await resolveSafePath(root, p, {
        mustExist: true,
        follow: false,
        agentWrite: true,
      });
      if (r.virtual === "/") throw new Error("루트는 삭제할 수 없습니다");
      resolved.push(r);
    }
    // 같은 항목이나 이미 고른 폴더 안의 항목은 한 번만 옮긴다
    const items = resolved
      .toSorted((a, b) => a.virtual.length - b.virtual.length)
      .filter((r, i, all) => !all.slice(0, i).some((o) => isSameOrInside(o.virtual, r.virtual)));
    const described: Array<{ path: string; label: string }> = [];
    for (const r of items) {
      const s = await lstat(r.real);
      if (s.isDirectory()) {
        const m = await measure(root, [r.real], { limit: 10_000 });
        described.push({
          path: r.virtual,
          label: `폴더, 파일 ${m.files}${m.partial ? "+" : ""}개, ${formatBytes(m.bytes)}`,
        });
      } else {
        described.push({ path: r.virtual, label: `파일, ${formatBytes(s.size)}` });
      }
    }
    return described;
  };

  const deleteFileTool: AgentToolDef<typeof deleteInput> = {
    name: "delete_file",
    description: `파일이나 폴더를 휴지통으로 옮긴다 (한 번에 ${MAX_DELETE}개까지). 사용자가 휴지통에서 되돌릴 수 있다`,
    risk: "destructive",
    input: deleteInput,
    preview: async (input) => {
      const items = await planDelete(input);
      return {
        title: `${items.length}개 항목을 휴지통으로`,
        summary: "휴지통에서 되돌릴 수 있습니다. 휴지통 보관 기간이 지나면 영구 삭제됩니다.",
        fields: items.map((i) => ({ label: "삭제", value: `${i.path} (${i.label})` })),
      };
    },
    execute: async (input) => {
      const items = await planDelete(input);
      if ((await blocked(items.map((i) => i.path))) !== null)
        return { paths: input.paths, ...aiBlockedResult("파일") };
      const trashed: string[] = [];
      try {
        for (const i of items) {
          await deps.trash.put(i.path);
          trashed.push(i.path);
          await ctx.audit({ action: "agent.file.trash", target: i.path });
        }
      } catch (err) {
        if (trashed.length === 0) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`${trashed.join(", ")}을(를) 휴지통으로 옮긴 뒤 실패했습니다: ${msg}`, {
          cause: err,
        });
      } finally {
        if (trashed.length > 0) changed(trashed.map((p) => parentPath(p)));
      }
      return { trashed, message: "휴지통으로 옮겼습니다. 사용자가 휴지통에서 되돌릴 수 있습니다." };
    },
  };

  return [
    writeFileTool,
    editFileTool,
    createFolderTool,
    moveFileTool,
    deleteFileTool,
  ] as AgentToolDef[];
}
