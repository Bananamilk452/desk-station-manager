import { z } from "zod";

// 공유 타깃 임시 보관함 (T13.9). public/sw.js가 같은 DB에 넣고, `/share` 화면이 읽어서 저장하거나 지운다.
// 서버에는 사용자가 저장 위치를 고른 뒤에만 보낸다. 보관 기간이 지나면 지운다.

export const SHARE_DB = "desk-share";
export const SHARE_STORE = "pending";
export const SHARE_KEY = "current";
export const SHARE_TTL_MS = 60 * 60 * 1000;

export interface PendingShareFile {
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

export interface PendingShare {
  id: string;
  createdAt: number;
  title: string | null;
  text: string | null;
  url: string | null;
  files: PendingShareFile[];
}

const pendingSchema = z.object({
  id: z.string().max(64),
  createdAt: z.number(),
  title: z.string().nullable().catch(null),
  text: z.string().nullable().catch(null),
  url: z.string().nullable().catch(null),
  files: z
    .array(
      z.object({
        name: z.string().catch(""),
        type: z.string().catch(""),
        size: z.number(),
        blob: z.instanceof(Blob),
      }),
    )
    .max(20),
});

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.addEventListener("upgradeneeded", () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE))
        req.result.createObjectStore(SHARE_STORE);
    });
    req.addEventListener("success", () => resolve(req.result));
    req.addEventListener("error", () => reject(req.error ?? new Error("indexedDB open failed")));
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(SHARE_STORE, mode);
    const req = fn(t.objectStore(SHARE_STORE));
    t.addEventListener("complete", () => {
      db.close();
      resolve(req?.result);
    });
    t.addEventListener("error", () => {
      db.close();
      reject(t.error ?? new Error("indexedDB transaction failed"));
    });
  });
}

/** 보관 중인 공유. 없거나 형식이 틀리거나 기간이 지났으면 지우고 null */
export async function readPendingShare(now = Date.now()): Promise<PendingShare | null> {
  if (typeof indexedDB === "undefined") return null;
  const v: unknown = await tx("readonly", (s) => s.get(SHARE_KEY));
  if (v === undefined) return null;
  const parsed = pendingSchema.safeParse(v);
  if (!parsed.success || now - parsed.data.createdAt > SHARE_TTL_MS) {
    await clearPendingShare();
    return null;
  }
  return parsed.data;
}

export async function clearPendingShare(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await tx("readwrite", (s) => s.delete(SHARE_KEY));
}
