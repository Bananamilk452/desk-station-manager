import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import { z } from "zod";
import {
  fileEntrySchema,
  listResponseSchema,
  smbStatusSchema,
  statResponseSchema,
  taskSchema,
  taskStartedSchema,
  trashItemSchema,
  uploadSessionSchema,
  type ConflictPolicy,
  type TaskInfo,
} from "../shared/types.ts";

// files API 클라이언트 (gateway `/api/modules/files/*`)

export const BASE = "/api/modules/files";

const q = (params: Record<string, string | number | boolean | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === false) continue;
    sp.set(k, v === true ? "1" : String(v));
  }
  return sp.toString();
};

export const rawUrl = (path: string, download = false) => `${BASE}/raw?${q({ path, download })}`;
export const thumbUrl = (path: string, size: 128 | 256 | 512 = 256) =>
  `${BASE}/thumb?${q({ path, size })}`;
export const zipUrl = (paths: string[]) => {
  const sp = new URLSearchParams();
  for (const p of paths) sp.append("path", p);
  return `${BASE}/zip?${sp.toString()}`;
};

export const filesApi = {
  list: (path: string, opts: { hidden?: boolean; dirsOnly?: boolean } = {}, signal?: AbortSignal) =>
    apiRequest(`${BASE}/list?${q({ path, hidden: opts.hidden, dirsOnly: opts.dirsOnly })}`, {
      schema: listResponseSchema,
      ...(signal ? { signal } : {}),
    }),
  stat: (path: string, measure = false) =>
    apiRequest(`${BASE}/stat?${q({ path, measure })}`, { schema: statResponseSchema }),
  search: (path: string, query: string, signal?: AbortSignal) =>
    apiRequest(`${BASE}/search?${q({ path, q: query })}`, {
      schema: z.object({
        path: z.string(),
        entries: z.array(fileEntrySchema),
        partial: z.boolean(),
      }),
      ...(signal ? { signal } : {}),
    }),
  text: async (
    path: string,
    maxBytes = 1024 * 1024,
  ): Promise<{ text: string; truncated: boolean }> => {
    const res = await fetch(rawUrl(path), {
      credentials: "same-origin",
      headers: { range: `bytes=0-${maxBytes - 1}` },
    });
    if (!res.ok && res.status !== 206)
      throw new ApiRequestError(res.status, "INTERNAL", "파일을 읽지 못했습니다");
    const total = Number(res.headers.get("content-range")?.split("/")[1] ?? "0");
    return { text: await res.text(), truncated: res.status === 206 && total > maxBytes };
  },
  mkdir: (dir: string, name: string, parents = false) =>
    apiRequest(`${BASE}/mkdir`, {
      method: "POST",
      body: { dir, name, parents },
      schema: z.object({ entry: fileEntrySchema }),
    }),
  newFile: (dir: string, name: string, content = "") =>
    apiRequest(`${BASE}/new-file`, {
      method: "POST",
      body: { dir, name, content },
      schema: z.object({ entry: fileEntrySchema }),
    }),
  rename: (path: string, name: string) =>
    apiRequest(`${BASE}/rename`, {
      method: "POST",
      body: { path, name },
      schema: z.object({ entry: fileEntrySchema }),
    }),
  conflicts: (sources: string[], dest: string) =>
    apiRequest(`${BASE}/conflicts`, {
      method: "POST",
      body: { sources, dest },
      schema: z.object({ conflicts: z.array(z.string()) }),
    }),
  transfer: (mode: "copy" | "move", sources: string[], dest: string, conflict: ConflictPolicy) =>
    apiRequest(`${BASE}/${mode}`, {
      method: "POST",
      body: { sources, dest, conflict },
      schema: taskStartedSchema,
    }),
  trash: (paths: string[]) =>
    apiRequest(`${BASE}/delete`, { method: "POST", body: { paths }, schema: taskStartedSchema }),
  trashList: () =>
    apiRequest(`${BASE}/trash`, { schema: z.object({ items: z.array(trashItemSchema) }) }),
  restore: (ids: string[], conflict: ConflictPolicy = "rename") =>
    apiRequest(`${BASE}/trash/restore`, {
      method: "POST",
      body: { ids, conflict },
      schema: taskStartedSchema,
    }),
  deleteForever: (ids: string[]) =>
    apiRequest(`${BASE}/trash/delete`, {
      method: "POST",
      body: { ids },
      schema: taskStartedSchema,
    }),
  emptyTrash: () =>
    apiRequest(`${BASE}/trash/empty`, { method: "POST", schema: taskStartedSchema }),
  compress: (paths: string[], name?: string) =>
    apiRequest(`${BASE}/compress`, {
      method: "POST",
      body: name === undefined ? { paths } : { paths, name },
      schema: taskStartedSchema,
    }),
  extract: (
    path: string,
    mode: "folder" | "here" = "folder",
    conflict: ConflictPolicy = "rename",
  ) =>
    apiRequest(`${BASE}/extract`, {
      method: "POST",
      body: { path, mode, conflict },
      schema: taskStartedSchema,
    }),
  tasks: () => apiRequest(`${BASE}/tasks`, { schema: z.object({ items: z.array(taskSchema) }) }),
  cancelTask: (id: string) => apiRequest(`${BASE}/tasks/${id}/cancel`, { method: "POST" }),
  clearTasks: () => apiRequest(`${BASE}/tasks`, { method: "DELETE" }),
  favorites: () =>
    apiRequest(`${BASE}/favorites`, {
      schema: z.object({
        items: z.array(z.object({ path: z.string(), name: z.string(), exists: z.boolean() })),
      }),
    }),
  setFavorites: (paths: string[]) =>
    apiRequest(`${BASE}/favorites`, {
      method: "PUT",
      body: { paths },
      schema: z.object({ paths: z.array(z.string()) }),
    }),
  smb: () => apiRequest(`${BASE}/smb`, { schema: smbStatusSchema }),
  setSmb: (username: string, password: string) =>
    apiRequest(`${BASE}/smb`, { method: "PUT", body: { username, password } }),
  clearSmb: () => apiRequest(`${BASE}/smb`, { method: "DELETE" }),
};

/**
 * 청크 업로드 (T2.4). 진행률은 서버가 작업(task) 이벤트로도 보내므로 작업 패널에 함께 나온다.
 * 실패한 청크는 3번까지 다시 보낸다.
 */
export async function uploadFile(
  file: File,
  dir: string,
  conflict: ConflictPolicy,
  opts: { signal?: AbortSignal; name?: string } = {},
): Promise<string | null> {
  const session = await apiRequest(`${BASE}/uploads`, {
    method: "POST",
    body: {
      dir,
      name: opts.name ?? file.name,
      size: file.size,
      conflict,
      ...(file.lastModified > 0 ? { lastModified: file.lastModified } : {}),
    },
    schema: uploadSessionSchema.omit({ taskId: true }).extend({ taskId: z.string() }),
  });
  let offset = 0;
  let failures = 0;
  try {
    while (offset < file.size) {
      opts.signal?.throwIfAborted();
      const end = Math.min(file.size, offset + session.chunkSize);
      const res = await fetch(`${BASE}/uploads/${session.id}?offset=${offset}`, {
        method: "PUT",
        credentials: "same-origin",
        body: file.slice(offset, end),
        headers: { "content-type": "application/octet-stream" },
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (res.ok) {
        offset = end;
        failures = 0;
        continue;
      }
      if (res.status === 404)
        throw new ApiRequestError(404, "NOT_FOUND", "업로드가 취소되었습니다");
      failures++;
      if (failures >= 3) throw new ApiRequestError(res.status, "INTERNAL", "업로드에 실패했습니다");
      // 서버가 받은 크기부터 다시 보낸다
      const st = await apiRequest(`${BASE}/uploads/${session.id}`, {
        schema: z.object({ received: z.number() }),
      });
      offset = st.received;
    }
    const done = await apiRequest(`${BASE}/uploads/${session.id}/complete`, {
      method: "POST",
      schema: z.object({ path: z.string().nullable() }),
    });
    return done.path;
  } catch (err) {
    await apiRequest(`${BASE}/uploads/${session.id}`, { method: "DELETE" }).catch(() => undefined);
    throw err;
  }
}

export type { TaskInfo };
