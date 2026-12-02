import { z } from "zod";

// notes API 형식. 경로는 볼트 기준 상대 경로(`folder/note.md`)다.

export const noteMetaSchema = z.object({
  path: z.string(),
  title: z.string(),
  mtime: z.number(),
  size: z.number(),
  tags: z.array(z.string()),
  /** 위키링크/상대 링크 대상 (해석 전 원문 대상) */
  links: z.array(z.string()),
});
export type NoteMeta = z.infer<typeof noteMetaSchema>;

export const noteIndexSchema = z.object({
  /** 볼트 폴더 (파일 볼륨 가상 경로) */
  vault: z.string(),
  attachmentsFolder: z.string(),
  notes: z.array(noteMetaSchema),
  /** 볼트 안의 모든 파일 (임베드 해석용) */
  files: z.array(z.string()),
  /** 빈 폴더 포함 모든 폴더 */
  folders: z.array(z.string()),
  partial: z.boolean(),
});
export type NoteIndex = z.infer<typeof noteIndexSchema>;

export const noteSchema = z.object({
  path: z.string(),
  content: z.string(),
  etag: z.string(),
  mtime: z.number(),
});
export type Note = z.infer<typeof noteSchema>;

export const saveResultSchema = z.object({ etag: z.string(), mtime: z.number() });
