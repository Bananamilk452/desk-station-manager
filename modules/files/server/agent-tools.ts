import { opendir, readFile, stat } from "node:fs/promises";
import type { AgentToolDef, ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { previewKindOf } from "../shared/kinds.ts";
import { isReservedPath, joinPath } from "../shared/paths.ts";
import { resolveSafePath } from "./safe-path.ts";

// files 에이전트 도구 (T6.32, ADR 029): list_files, read_file (read). 파일 내용은 외부 콘텐츠(untrusted)다.
// 문서 도구(docx/pdf 등)와 create_document는 docs-tools.ts.

export const MAX_READ_FILE_BYTES = 256 * 1024;
const MAX_LIST = 300;

const listInput = z.object({
  path: z.string().min(1).max(4096).default("/").describe("폴더 경로 (파일 볼륨 기준, 예: /Docs)"),
});
const readInput = z.object({
  path: z.string().min(1).max(4096).describe("텍스트 파일 경로 (예: /Docs/todo.txt)"),
});

export function isReadableText(name: string): boolean {
  const k = previewKindOf(name);
  return k === "text" || k === "code" || k === "markdown";
}

export function filesAgentTools(_ctx: ModuleContext, root: string): AgentToolDef[] {
  const listFiles: AgentToolDef<typeof listInput> = {
    name: "list_files",
    description: "폴더 안의 파일과 하위 폴더 목록 (이름, 크기, 수정 시각)",
    risk: "read",
    input: listInput,
    execute: async (input) => {
      const dir = await resolveSafePath(root, input.path, { mustExist: true });
      const items: Array<{
        name: string;
        path: string;
        type: "file" | "dir";
        size: number;
        mtime: string;
      }> = [];
      let total = 0;
      for await (const e of await opendir(dir.real)) {
        const p = joinPath(dir.virtual, e.name);
        if (isReservedPath(p)) continue;
        total++;
        if (items.length >= MAX_LIST) continue;
        if (!e.isFile() && !e.isDirectory()) continue;
        const s = await stat(`${dir.real}/${e.name}`).catch(() => null);
        if (s === null) continue;
        items.push({
          name: e.name,
          path: p,
          type: e.isDirectory() ? "dir" : "file",
          size: e.isDirectory() ? 0 : s.size,
          mtime: s.mtime.toISOString(),
        });
      }
      items.sort((a, b) =>
        a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1,
      );
      return {
        path: dir.virtual,
        items,
        truncated: total > items.length,
        link: `/app/files?path=${encodeURIComponent(dir.virtual)}`,
      };
    },
  };

  const readFileTool: AgentToolDef<typeof readInput> = {
    name: "read_file",
    description:
      "텍스트 파일(.txt, .md, .csv, 코드 등) 내용을 읽는다 (256KB까지). Office/PDF는 docx_read/pdf_read 등을 쓴다",
    risk: "read",
    untrusted: true,
    input: readInput,
    execute: async (input) => {
      const f = await resolveSafePath(root, input.path, { mustExist: true });
      const s = await stat(f.real);
      if (!s.isFile()) throw new Error("파일이 아닙니다");
      if (!isReadableText(f.virtual))
        throw new Error(
          "텍스트 파일만 읽을 수 있습니다. 문서는 docx_read/pdf_read/xlsx_read/pptx_read를 쓰세요",
        );
      const buf = await readFile(f.real);
      const slice = buf.subarray(0, MAX_READ_FILE_BYTES);
      if (slice.includes(0)) throw new Error("바이너리 파일은 읽을 수 없습니다");
      return {
        path: f.virtual,
        size: s.size,
        truncated: buf.length > MAX_READ_FILE_BYTES,
        content: slice.toString("utf8"),
      };
    },
  };

  return [listFiles, readFileTool] as AgentToolDef[];
}
