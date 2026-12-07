import path from "node:path";
import { safeShareName } from "@desk/module-files/share";
import { validateNewName } from "@desk/module-files/shared/paths";
import {
  defineShareHandler,
  type ModuleContext,
  type ShareHandlerDef,
} from "@desk/module-sdk/server";
import { z } from "zod";
import { appendText } from "./agent-tools.ts";
import { NOTE_EXT, VaultError, vaultVirtual, type Vault } from "./vault.ts";

// 공유 타깃 "메모" (T13.10, T13.13, ADR 053)
// - 새 메모 또는 기존 메모 끝에 덧붙이기. 빠른 메모(`/api/capture`)는 받은 메모에 덧붙인다(없으면 만든다).
// - 이미지는 첨부 폴더에 저장하고 `![[이름]]`으로 넣는다. 경로 검증은 Vault(resolveSafePath)가 한다.

const notePath = z.string().min(1).max(1024);

export const notesShareOptions = z.object({
  mode: z.enum(["new", "append"]).default("new"),
  /** append: 덧붙일 메모(볼트 기준 상대 경로 또는 `/`로 시작하는 파일 볼륨 경로). new: 넣을 폴더(볼트 기준, 비우면 볼트) */
  path: notePath.optional(),
});

function localStamp(tz: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  return parts.replace(",", "");
}

/** 공유 내용 → 마크다운 본문 (제목은 따로) */
export function shareBody(
  input: { text: string | null; url: string | null },
  embeds: string[],
): string {
  const parts: string[] = [];
  if (input.url !== null) parts.push(`<${input.url}>`);
  if (input.text !== null) parts.push(input.text);
  if (embeds.length > 0) parts.push(embeds.map((e) => `![[${e}]]`).join("\n"));
  return parts.join("\n\n");
}

function titleOf(input: { title: string | null; text: string | null; url: string | null }): string {
  if (input.title !== null) return input.title.replace(/\s+/g, " ").slice(0, 80);
  const first = input.text?.split("\n").find((l) => l.trim() !== "");
  if (first !== undefined) return first.trim().slice(0, 60);
  if (input.url !== null) {
    try {
      return new URL(input.url).host;
    } catch {
      // 아래 기본값
    }
  }
  return "공유한 메모";
}

export function notesShareHandler(
  ctx: ModuleContext,
  vault: Vault,
  settings: () => Promise<{ vaultPath: string; attachmentsFolder: string }>,
): ShareHandlerDef {
  return defineShareHandler({
    id: "notes.note",
    options: notesShareOptions,
    save: async (input, options) => {
      const s = await settings();
      const tz = await ctx.timezone();
      const embeds: string[] = [];
      for (const f of input.files) {
        const name = safeShareName(f.name, f.type, `공유 이미지 ${Date.now().toString(36)}`);
        const rel = await vault.saveAttachment(
          s.vaultPath,
          s.attachmentsFolder,
          name,
          Buffer.from(f.data),
        );
        embeds.push(path.posix.basename(rel));
      }
      const title = titleOf(input);
      const body = shareBody(input, embeds);

      let rel: string;
      let created: boolean;
      if (options.mode === "append") {
        if (options.path === undefined) throw new VaultError("not-note", "덧붙일 메모를 고르세요");
        rel = options.path;
        if (!NOTE_EXT.test(rel))
          throw new VaultError("not-note", "메모 경로는 .md로 끝나야 합니다");
        validateNewName(path.posix.basename(rel));
        const etag = await vault.currentEtag(s.vaultPath, rel);
        const before = etag === null ? "" : (await vault.read(s.vaultPath, rel)).content;
        const virtual = vaultVirtual(s.vaultPath, rel);
        if (etag !== null)
          await ctx.versions
            .capture(virtual, { source: "web", phase: "before" })
            .catch((err: unknown) =>
              ctx.logger.warn({ err: String(err) }, "version capture failed"),
            );
        const heading = `## ${localStamp(tz)}${input.title === null ? "" : ` ${title}`}`;
        await vault.write(
          s.vaultPath,
          rel,
          appendText(before, body === "" ? heading : `${heading}\n\n${body}`),
          etag,
        );
        created = etag === null;
      } else {
        const folder = (options.path ?? "").replace(/^\/+|\/+$/g, "");
        const stem = safeShareName(title, "", "공유한 메모").replace(NOTE_EXT, "");
        const content = `# ${title}\n\n${body}\n`;
        rel = "";
        for (let n = 1; n < 100; n++) {
          const name = n === 1 ? `${stem}.md` : `${stem} ${n}.md`;
          const candidate = folder === "" ? name : `${folder}/${name}`;
          if ((await vault.currentEtag(s.vaultPath, candidate)) !== null) continue;
          rel = candidate;
          break;
        }
        if (rel === "") throw new VaultError("conflict", "메모 이름을 정하지 못했습니다");
        await vault.write(s.vaultPath, rel, content, null);
        created = true;
      }
      const virtual = vaultVirtual(s.vaultPath, rel);
      await ctx.versions
        .capture(virtual, { source: "web", phase: "after" })
        .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
      void ctx.search.changed("note", [virtual]).catch(() => undefined);
      const name = path.posix.basename(virtual).replace(NOTE_EXT, "");
      return {
        summary: created ? `메모 '${name}'을(를) 만들었습니다` : `메모 '${name}'에 덧붙였습니다`,
        link: `/app/notes?path=${encodeURIComponent(virtual)}`,
      };
    },
  });
}
