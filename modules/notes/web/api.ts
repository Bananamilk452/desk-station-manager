import { apiRequest } from "@desk/module-sdk/web";
import { z } from "zod";
import { noteIndexSchema, noteSchema, saveResultSchema } from "../shared/types.ts";

// notes API 클라이언트. 폴더 만들기/이름 바꾸기/삭제는 files API를 그대로 쓴다.

const BASE = "/api/modules/notes";
const FILES = "/api/modules/files";

export const notesApi = {
  index: () => apiRequest(`${BASE}/index`, { schema: noteIndexSchema }),
  read: (path: string) =>
    apiRequest(`${BASE}/note?path=${encodeURIComponent(path)}`, { schema: noteSchema }),
  save: (path: string, content: string, baseEtag: string | null) =>
    apiRequest(`${BASE}/note`, {
      method: "PUT",
      body: { path, content, baseEtag },
      schema: saveResultSchema,
    }),
  attach: async (file: File): Promise<{ path: string; markdown: string }> => {
    const res = await fetch(`${BASE}/attachments`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": file.type },
      body: file,
    });
    const body: unknown = await res.json();
    if (!res.ok) {
      const msg = z.object({ error: z.object({ message: z.string() }) }).safeParse(body);
      throw new Error(msg.success ? msg.data.error.message : "첨부를 저장하지 못했습니다");
    }
    return z.object({ path: z.string(), markdown: z.string() }).parse(body);
  },
  /** T6.35: DOCX/PDF로 내보내기 (같은 폴더에 새 파일) */
  exportNote: (path: string, format: "docx" | "pdf") =>
    apiRequest(`${BASE}/export`, {
      method: "POST",
      body: { path, format },
      schema: z.object({ path: z.string() }),
    }),
  mkdir: (dir: string, name: string) =>
    apiRequest(`${FILES}/mkdir`, { method: "POST", body: { dir, name, parents: true } }),
  rename: (path: string, name: string) =>
    apiRequest(`${FILES}/rename`, { method: "POST", body: { path, name } }),
  trash: (paths: string[]) => apiRequest(`${FILES}/delete`, { method: "POST", body: { paths } }),
};

export const rawUrl = (absPath: string) => `${FILES}/raw?path=${encodeURIComponent(absPath)}`;

/** 볼트 상대 경로 → 파일 볼륨 절대 경로 */
export function toAbs(vault: string, rel: string): string {
  if (rel.startsWith("/")) return rel;
  return vault === "/" ? `/${rel}` : `${vault}/${rel}`;
}

/** 파일 볼륨 절대 경로 → 볼트 상대 경로 (볼트 밖이면 그대로 절대 경로) */
export function toVaultRel(vault: string, abs: string): string {
  if (vault === "/") return abs.replace(/^\//, "");
  return abs.startsWith(`${vault}/`) ? abs.slice(vault.length + 1) : abs;
}
