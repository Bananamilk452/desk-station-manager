import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  defineShareHandler,
  type ModuleContext,
  type ShareFile,
  type ShareHandlerDef,
  type ShareInput,
} from "@desk/module-sdk/server";
import { z } from "zod";
import { joinPath, validateNewName } from "../shared/paths.ts";
import { resolveConflict } from "./fs-utils.ts";
import { resolveSafePath } from "./safe-path.ts";

// 공유 타깃 "파일" (T13.10, T13.11, ADR 053) 🔒
// - 폴더는 resolveSafePath로 검증한다(볼륨 밖, `.desk`, 루트 밖을 가리키는 링크 거부). 없으면 만든다.
// - 이름은 그대로 믿지 않는다: 검증에 실패하면 금지 문자를 바꾸고, 그래도 안 되면 시각으로 이름을 짓는다.
// - 같은 이름이 있으면 `이름 (2).ext`로 피한다(덮어쓰지 않는다). 쓰기는 `wx`로 한다.

const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/avif": "avif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "video/mp4": "mp4",
  "audio/mpeg": "mp3",
};

const p2 = (n: number) => String(n).padStart(2, "0");

/** `20261207-093015` (서버 시각) */
export function stamp(now = new Date()): string {
  return `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
}

/** 공유 파일 이름을 저장할 수 있는 이름으로 바꾼다 */
export function safeShareName(name: string, type: string, fallbackStem: string): string {
  const ext = MIME_EXT[type.toLowerCase().split(";")[0]?.trim() ?? ""] ?? "";
  const fallback = ext === "" ? fallbackStem : `${fallbackStem}.${ext}`;
  try {
    return validateNewName(name);
  } catch {
    const fixed = name
      // oxlint-disable-next-line no-control-regex -- 제어 문자를 지우는 것이 목적이다
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
      .replace(/[<>:"|?*/\\]/g, "_")
      .replace(/[. ]+$/, "")
      .trim();
    try {
      return validateNewName(fixed.slice(0, 120));
    } catch {
      return fallback;
    }
  }
}

/** 텍스트/링크 공유를 마크다운으로 */
export function shareMarkdown(input: Pick<ShareInput, "title" | "text" | "url">): string {
  const parts: string[] = [];
  if (input.title !== null) parts.push(`# ${input.title.replace(/\s+/g, " ")}`);
  if (input.url !== null) parts.push(`<${input.url}>`);
  if (input.text !== null) parts.push(input.text);
  return `${parts.join("\n\n")}\n`;
}

/** 공유 파일들을 폴더에 저장하고 가상 경로를 돌려준다 */
export async function saveSharedFiles(
  root: string,
  folder: string,
  files: Array<Pick<ShareFile, "name" | "type" | "data">>,
  now = new Date(),
): Promise<string[]> {
  const dir = await resolveSafePath(root, folder);
  await mkdir(dir.real, { recursive: true });
  // 만든 뒤 다시 확인한다 (그사이 링크로 바뀐 경우)
  const checked = await resolveSafePath(root, dir.virtual, { mustExist: true });
  const out: string[] = [];
  for (const [i, f] of files.entries()) {
    const name = safeShareName(f.name, f.type, `공유 ${stamp(now)}${i === 0 ? "" : `-${i + 1}`}`);
    const target = await resolveSafePath(root, joinPath(checked.virtual, name), { follow: false });
    const decided = await resolveConflict(target.real, "rename");
    if (decided === null) throw new Error("저장할 이름을 정하지 못했습니다");
    await writeFile(decided.dest, f.data, { flag: "wx" });
    out.push(joinPath(checked.virtual, path.basename(decided.dest)));
  }
  return out;
}

const folderOption = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^\/[^\\]*$/, "/로 시작하는 폴더 경로");

export function filesShareHandler(ctx: ModuleContext, root: string): ShareHandlerDef {
  return defineShareHandler({
    id: "files.save",
    options: z.object({ folder: folderOption.default("/Inbox") }),
    save: async (input, options) => {
      const now = new Date();
      const files: Array<Pick<ShareFile, "name" | "type" | "data">> = [...input.files];
      // 파일 없이 텍스트/링크만 오면 .md 파일 하나로 저장한다
      if (files.length === 0) {
        const stem =
          input.title === null
            ? `공유 ${stamp(now)}`
            : safeShareName(input.title.slice(0, 80), "", `공유 ${stamp(now)}`);
        files.push({
          name: `${stem}.md`,
          type: "text/markdown",
          data: new TextEncoder().encode(shareMarkdown(input)),
        });
      }
      const saved = await saveSharedFiles(root, options.folder, files, now);
      for (const p of saved)
        await ctx.versions
          .capture(p, { source: "upload", phase: "after" })
          .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
      void ctx.search.changed("file", saved).catch(() => undefined);
      const folder = saved[0] === undefined ? options.folder : path.posix.dirname(saved[0]);
      return {
        summary:
          saved.length === 1
            ? `'${path.posix.basename(saved[0] ?? "")}'을(를) ${folder}에 저장했습니다`
            : `파일 ${saved.length}개를 ${folder}에 저장했습니다`,
        link: `/app/files?path=${encodeURIComponent(folder)}`,
      };
    },
  });
}
