import { ApiRequestError } from "@desk/module-sdk/web";
import { useEffect, useState, useSyncExternalStore } from "react";
import { notesApi } from "./api.ts";

// 열린 메모 하나의 상태 (T2.29 디바운스 저장 + 충돌 감지, T2.30 외부 수정 감지).
// React 밖의 작은 상태 저장소로 두고 useSyncExternalStore로 읽는다 (타이머/비동기 저장을 다루기 쉽다).

export type SaveStatus = "loading" | "saved" | "dirty" | "saving" | "conflict" | "error";

export interface NoteSnapshot {
  path: string | null;
  content: string;
  status: SaveStatus;
  error: string | null;
  /** 디스크에서 다른 곳(SMB 등)이 바꾼 내용이 있다 */
  externalChange: boolean;
}

export const SAVE_DELAY_MS = 800;

export interface NoteApi {
  read: typeof notesApi.read;
  save: typeof notesApi.save;
}

export class NoteStore {
  #snap: NoteSnapshot = {
    path: null,
    content: "",
    status: "saved",
    error: null,
    externalChange: false,
  };
  #etag: string | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #inflight: Promise<void> | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #api: NoteApi;

  constructor(api: NoteApi = notesApi) {
    this.#api = api;
  }

  subscribe = (fn: () => void) => {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  };

  getSnapshot = () => this.#snap;

  #set(patch: Partial<NoteSnapshot>) {
    this.#snap = { ...this.#snap, ...patch };
    for (const l of this.#listeners) l();
  }

  /** 다른 메모로 바꾼다. 이전 메모의 남은 변경은 먼저 저장한다 */
  async open(path: string | null): Promise<void> {
    if (path === this.#snap.path) return;
    await this.flush();
    this.#etag = null;
    this.#set({
      path,
      content: "",
      status: path === null ? "saved" : "loading",
      error: null,
      externalChange: false,
    });
    if (path !== null) await this.#load(path);
  }

  async #load(path: string) {
    try {
      const note = await this.#api.read(path);
      if (this.#snap.path !== path) return;
      this.#etag = note.etag;
      this.#set({ content: note.content, status: "saved", error: null, externalChange: false });
    } catch (err) {
      if (this.#snap.path !== path) return;
      this.#set({ status: "error", error: errorText(err) });
    }
  }

  setContent(text: string) {
    const st = this.#snap.status;
    if (st === "loading") return;
    this.#set({ content: text, status: st === "conflict" ? "conflict" : "dirty" });
    if (st === "conflict") return;
    this.#schedule();
  }

  #schedule() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.saveNow(), SAVE_DELAY_MS);
  }

  async saveNow(): Promise<void> {
    if (this.#inflight !== null) await this.#inflight;
    if (this.#snap.status !== "dirty" && this.#snap.status !== "error") return;
    if (this.#snap.path === null) return;
    const p = this.#save();
    this.#inflight = p;
    try {
      await p;
    } finally {
      this.#inflight = null;
    }
  }

  async #save() {
    const path = this.#snap.path;
    if (path === null) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const text = this.#snap.content;
    this.#set({ status: "saving" });
    try {
      const res = await this.#api.save(path, text, this.#etag);
      if (this.#snap.path !== path) return;
      this.#etag = res.etag;
      // 저장하는 동안 더 입력했으면 dirty로 남기고 다시 예약한다
      if (this.#snap.content === text) this.#set({ status: "saved", error: null });
      else {
        this.#set({ status: "dirty" });
        this.#schedule();
      }
    } catch (err) {
      if (this.#snap.path !== path) return;
      if (err instanceof ApiRequestError && err.code === "CONFLICT") {
        this.#set({ status: "conflict", externalChange: true });
        return;
      }
      this.#set({ status: "error", error: errorText(err) });
    }
  }

  /** 남은 변경을 바로 저장한다 (메모 전환, 창 닫기) */
  async flush(): Promise<void> {
    if (this.#timer !== null && this.#snap.status === "dirty") {
      clearTimeout(this.#timer);
      this.#timer = null;
      await this.saveNow().catch(() => undefined);
    }
  }

  /** 충돌 해결: 디스크 내용으로 바꾼다 (내 변경 버림) */
  async reloadFromDisk(): Promise<void> {
    const path = this.#snap.path;
    if (path === null) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#set({ status: "loading" });
    await this.#load(path);
  }

  /** 충돌 해결: 내 내용으로 덮어쓴다 */
  async overwriteDisk(): Promise<void> {
    const path = this.#snap.path;
    if (path === null) return;
    const disk = await this.#api.read(path).catch(() => null);
    this.#etag = disk?.etag ?? null;
    this.#set({ status: "dirty", externalChange: false });
    await this.saveNow();
  }

  /** 파일이 바뀌었다는 알림(SSE). 내 저장이면 무시, 편집 중이 아니면 다시 읽고, 편집 중이면 충돌로 표시한다 */
  async onDiskChanged(): Promise<"reloaded" | "conflict" | "same"> {
    const path = this.#snap.path;
    if (path === null || this.#snap.status === "saving" || this.#snap.status === "loading")
      return "same";
    const disk = await this.#api.read(path).catch(() => null);
    if (disk === null || disk.etag === this.#etag || this.#snap.path !== path) return "same";
    if (this.#snap.status === "dirty" || this.#snap.status === "conflict") {
      if (this.#timer !== null) clearTimeout(this.#timer);
      this.#timer = null;
      this.#set({ status: "conflict", externalChange: true });
      return "conflict";
    }
    this.#etag = disk.etag;
    this.#set({ content: disk.content, status: "saved" });
    return "reloaded";
  }

  dispose() {
    void this.flush();
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function useNote(path: string | null): NoteSnapshot & { store: NoteStore } {
  const [store] = useState(() => new NoteStore());
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => {
    void store.open(path);
  }, [store, path]);
  useEffect(() => () => store.dispose(), [store]);
  return { ...snap, store };
}
