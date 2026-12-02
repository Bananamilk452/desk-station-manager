import { z } from "zod";

// files API의 요청/응답 형식. 서버는 응답을 이 타입으로 만들고, 웹은 이 스키마로 검증한다.

export const conflictPolicySchema = z.enum(["overwrite", "skip", "rename"]);
export type ConflictPolicy = z.infer<typeof conflictPolicySchema>;

export const fileEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(["dir", "file", "symlink", "other"]),
  size: z.number(),
  mtime: z.number(),
  ext: z.string(),
  mime: z.string(),
  hidden: z.boolean(),
  /** 심볼릭 링크가 파일 볼륨 밖을 가리키거나 대상이 없다 (열 수 없음) */
  broken: z.boolean().optional(),
});
export type FileEntry = z.infer<typeof fileEntrySchema>;

export const listResponseSchema = z.object({
  path: z.string(),
  entries: z.array(fileEntrySchema),
});
export type ListResponse = z.infer<typeof listResponseSchema>;

export const statResponseSchema = fileEntrySchema.extend({
  ctime: z.number(),
  mode: z.string(),
  /** 폴더일 때: 하위 항목 수와 전체 크기. 너무 크면 partial=true */
  contents: z
    .object({ files: z.number(), dirs: z.number(), bytes: z.number(), partial: z.boolean() })
    .optional(),
});
export type StatResponse = z.infer<typeof statResponseSchema>;

export const taskKindSchema = z.enum([
  "copy",
  "move",
  "trash",
  "delete",
  "restore",
  "empty-trash",
  "upload",
  "compress",
  "extract",
]);
export type TaskKind = z.infer<typeof taskKindSchema>;

export const taskSchema = z.object({
  id: z.string(),
  kind: taskKindSchema,
  title: z.string(),
  state: z.enum(["running", "done", "failed", "cancelled"]),
  /** 처리한 항목/바이트 수와 전체 (전체를 모르면 0) */
  done: z.number(),
  total: z.number(),
  bytesDone: z.number(),
  bytesTotal: z.number(),
  current: z.string().nullable(),
  error: z.string().nullable(),
  skipped: z.number(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
  /** 작업이 바꾼 폴더 (UI 새로고침용) */
  dirs: z.array(z.string()),
});
export type TaskInfo = z.infer<typeof taskSchema>;

export const taskStartedSchema = z.object({ task: taskSchema });

export const trashItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  originalPath: z.string(),
  deletedAt: z.number(),
  type: z.enum(["dir", "file", "symlink", "other"]),
  size: z.number(),
});
export type TrashItem = z.infer<typeof trashItemSchema>;

export const changedEventSchema = z.object({
  /** 내용이 바뀐 폴더 */
  dirs: z.array(z.string()),
  /** 바뀐 파일/폴더 경로와 종류 */
  paths: z.array(
    z.object({
      path: z.string(),
      event: z.enum(["add", "change", "unlink", "addDir", "unlinkDir"]),
    }),
  ),
});
export type ChangedEvent = z.infer<typeof changedEventSchema>;

export const smbStatusSchema = z.object({
  configured: z.boolean(),
  username: z.string().nullable(),
  share: z.string(),
  port: z.number(),
  updatedAt: z.number().nullable(),
});
export type SmbStatus = z.infer<typeof smbStatusSchema>;

export const uploadSessionSchema = z.object({
  id: z.string(),
  received: z.number(),
  size: z.number(),
  chunkSize: z.number(),
  taskId: z.string(),
});
