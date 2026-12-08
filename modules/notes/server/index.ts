import { stat } from "node:fs/promises";
import path from "node:path";
import { onModuleError, toAppError, validate } from "@desk/module-files/http";
import { toVirtualPath } from "@desk/module-files/safe-path";
import { validateNewName } from "@desk/module-files/shared/paths";
import { defineServerModule, type ModuleContext, type ResourceInfo } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import { manifest } from "../manifest.ts";
import { exportMarkdown } from "@desk/module-files/docs-tools";
import { notesAgentTools } from "./agent-tools.ts";
import { notesConnector } from "./search.ts";
import { notesShareHandler } from "./share.ts";
import { MAX_NOTE_BYTES, NOTE_EXT, Vault, VaultError, vaultVirtual } from "./vault.ts";

// notes 서버 (SPEC 7.2, T2.24~T2.33). 경로 검증은 files 모듈의 resolveSafePath를 그대로 쓴다.

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

export interface NotesSettings {
  vaultPath: string;
  attachmentsFolder: string;
}

export async function readNotesSettings(ctx: ModuleContext): Promise<NotesSettings> {
  const v = await ctx.getSettings();
  return {
    vaultPath: typeof v["vaultPath"] === "string" ? v["vaultPath"] : "/Notes",
    attachmentsFolder:
      typeof v["attachmentsFolder"] === "string" ? v["attachmentsFolder"] : "attachments",
  };
}

const relPath = z.string().min(1).max(4096);

function toError(err: unknown): unknown {
  if (err instanceof VaultError) {
    if (err.kind === "conflict") return new AppError(ErrorCode.Conflict, err.message);
    return new AppError(ErrorCode.BadRequest, err.message);
  }
  return toAppError(err) ?? err;
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toError(err);
  }
}

const p = (n: number) => String(n).padStart(2, "0");

function timestampName(now = new Date()): string {
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

export function createNotesApp(ctx: ModuleContext, vault: Vault) {
  const app = new Hono()
    .get("/index", async (c) => {
      const s = await readNotesSettings(ctx);
      return c.json(await guard(() => vault.index(s.vaultPath, s.attachmentsFolder)));
    })
    .get("/note", validate("query", z.object({ path: relPath })), async (c) => {
      const s = await readNotesSettings(ctx);
      const rel = c.req.valid("query").path;
      const note = await guard(() => vault.read(s.vaultPath, rel));
      return c.json({ path: rel, ...note });
    })
    .put(
      "/note",
      validate(
        "json",
        z.object({
          path: relPath,
          content: z.string().max(MAX_NOTE_BYTES),
          baseEtag: z.string().max(64).nullable(),
        }),
      ),
      async (c) => {
        const s = await readNotesSettings(ctx);
        const b = c.req.valid("json");
        // 새 파일이면 마지막 이름을 검사한다
        if (b.baseEtag === null)
          await guard(async () => validateNewName(path.posix.basename(b.path)));
        const virtual = vaultVirtual(s.vaultPath, b.path);
        // T11.4: 버전 기록. 버전 저장소 문제로 메모 저장을 막지 않는다 (ADR 047)
        const version = (phase: "before" | "after") =>
          ctx.versions
            .capture(virtual, { source: "web", phase, bundle: phase === "after" })
            .catch((err: unknown) =>
              ctx.logger.warn({ err: String(err) }, "note version capture failed"),
            );
        if (b.baseEtag !== null) await version("before");
        const res = await guard(() => vault.write(s.vaultPath, b.path, b.content, b.baseEtag));
        await version("after");
        // 감시자가 꺼져 있어도 검색에 바로 반영한다 (같은 내용이면 인덱서가 건너뛴다)
        void ctx.search.changed("note", [virtual]).catch(() => undefined);
        return c.json(res);
      },
    )
    // T6.35: 메모를 DOCX/PDF로 내보낸다 (docrunner, 같은 폴더에 새 파일)
    .post(
      "/export",
      validate("json", z.object({ path: relPath, format: z.enum(["docx", "pdf"]) })),
      async (c) => {
        const s = await readNotesSettings(ctx);
        const b = c.req.valid("json");
        const note = await guard(() => vault.read(s.vaultPath, b.path));
        const src = vaultVirtual(s.vaultPath, b.path);
        const dest = src.replace(/\.(md|markdown)$/i, `.${b.format}`);
        const saved = await guard(() =>
          exportMarkdown(
            ctx,
            { root: path.join(ctx.paths.data, "files") },
            {
              markdown: note.content,
              dest,
              format: b.format,
              title: path.posix.basename(src).replace(/\.(md|markdown)$/i, ""),
            },
          ),
        );
        await ctx.audit({ action: "export", target: saved, meta: { format: b.format } });
        return c.json({ path: saved });
      },
    )
    .post(
      "/attachments",
      validate("query", z.object({ name: z.string().max(200).optional() })),
      async (c) => {
        const s = await readNotesSettings(ctx);
        const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim() ?? "";
        const ext = IMAGE_TYPES[type];
        if (ext === undefined)
          throw new AppError(
            ErrorCode.BadRequest,
            "이미지(png, jpg, gif, webp, avif)만 붙여넣을 수 있습니다",
          );
        const len = Number(c.req.header("content-length") ?? "0");
        if (len > MAX_ATTACHMENT_BYTES)
          throw new AppError(ErrorCode.BadRequest, "첨부가 너무 큽니다 (25MB 초과)");
        const buf = Buffer.from(await c.req.arrayBuffer());
        if (buf.length > MAX_ATTACHMENT_BYTES)
          throw new AppError(ErrorCode.BadRequest, "첨부가 너무 큽니다 (25MB 초과)");
        const requested = c.req.valid("query").name;
        const name = await guard(async () =>
          validateNewName(
            requested !== undefined && requested !== ""
              ? requested
              : `Pasted image ${timestampName()}.${ext}`,
          ),
        );
        const rel = await guard(() =>
          vault.saveAttachment(s.vaultPath, s.attachmentsFolder, name, buf),
        );
        await ctx.audit({ action: "attachment.save", target: rel });
        return c.json({ path: rel, markdown: `![[${path.posix.basename(rel)}]]` });
      },
    );
  app.onError(onModuleError((err) => ctx.logger.error({ err }, "notes request failed")));
  return app;
}

/** 메모 항목 확인: `.md`이고 파일 볼륨 안에 실제로 있는 파일만 */
async function noteAt(
  ctx: ModuleContext,
  id: string,
): Promise<{ vault: string; info: ResourceInfo } | null> {
  if (!id.startsWith("/") || !NOTE_EXT.test(id)) return null;
  const s = await readNotesSettings(ctx);
  const r = await vaultOf(ctx)
    .resolve(s.vaultPath, id, { mustExist: true })
    .catch(() => null);
  if (r === null || !r.exists) return null;
  const st = await stat(r.real).catch(() => null);
  if (st === null || !st.isFile()) return null;
  // AI 금지 판단은 심볼릭 링크를 푼 실제 위치로 한다
  const real = (await toVirtualPath(vaultOf(ctx).root, r.real)) ?? r.virtual;
  return {
    vault: s.vaultPath,
    info: {
      ref: { kind: "note", id: r.virtual },
      title: path.posix.basename(r.virtual).replace(NOTE_EXT, ""),
      uri: `/app/notes?path=${encodeURIComponent(r.virtual)}`,
      scope: { type: "path", path: real.normalize("NFC") },
    },
  };
}

const vaults = new WeakMap<ModuleContext, Vault>();
function vaultOf(ctx: ModuleContext): Vault {
  let v = vaults.get(ctx);
  if (v === undefined) {
    v = new Vault(path.join(ctx.paths.data, "files"));
    vaults.set(ctx, v);
  }
  return v;
}

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) => createNotesApp(ctx, vaultOf(ctx)).fetch,
  searchSources: (ctx) => [
    {
      id: "notes",
      name: "메모",
      connector: notesConnector(vaultOf(ctx), () => readNotesSettings(ctx)),
    },
  ],
  agentTools: (ctx) => notesAgentTools(ctx, vaultOf(ctx), () => readNotesSettings(ctx)),
  // 모듈 SDK v9: 자동화 동작 (같은 에이전트 도구를 쓴다, ADR 049)
  automation: () => ({
    actions: [
      { id: "notes.read", name: "메모 읽기", tool: "read_note" },
      { id: "notes.create", name: "메모 만들기", tool: "create_note" },
      { id: "notes.append", name: "메모에 덧붙이기", tool: "append_note" },
    ],
  }),
  // 모듈 SDK v10: 공유 타깃 "메모" (ADR 052, 053)
  shareHandlers: (ctx) => [notesShareHandler(ctx, vaultOf(ctx), () => readNotesSettings(ctx))],
  // 모듈 SDK v7: 메모 항목 (할 일 링크 검증, AI 액션 입력). ID는 파일 볼륨 가상 경로(`/Notes/a.md`)
  resources: (ctx) => [
    {
      kind: "note",
      describe: async (id) => {
        const note = await noteAt(ctx, id);
        return note === null ? null : note.info;
      },
      read: async (id) => {
        const note = await noteAt(ctx, id);
        if (note === null) return null;
        const n = await vaultOf(ctx).read(note.vault, note.info.ref.id);
        return { ...note.info, text: n.content, etag: n.etag };
      },
    },
  ],
  // 볼트 위치가 바뀌면 메모 인덱스를 다시 맞춘다
  onSettingsChange: async (_value, ctx) => {
    await ctx.search.resync("note");
  },
  init: async (ctx) => {
    // 볼트 폴더가 없으면 만든다 (첫 실행 안내용 메모 포함)
    const s = await readNotesSettings(ctx);
    const v = vaultOf(ctx);
    const dir = await v.resolve(s.vaultPath, "").catch(() => null);
    if (dir !== null && !dir.exists) {
      await v
        .write(s.vaultPath, "시작하기.md", WELCOME, null)
        .catch((err: unknown) =>
          ctx.logger.warn({ err: String(err) }, "failed to create welcome note"),
        );
    }
  },
});

const WELCOME = `---
title: 시작하기
tags: [안내]
---
# 시작하기

이 폴더는 파일 볼륨의 \`/Notes\`이고 옵시디언 볼트와 같은 형식입니다. SMB로 연결해 다른 편집기로 열어도 됩니다.

- \`[[위키링크]]\`로 다른 메모에 연결합니다. 없는 메모를 누르면 새로 만듭니다.
- 이미지를 붙여넣으면 \`attachments\` 폴더에 저장됩니다.
- 맨 위의 \`---\` 블록은 프론트매터입니다. \`tags\`는 태그 패널에 나옵니다. #안내
`;
