import { randomUUID } from "node:crypto";
import type { TaskInfo, TaskKind } from "../shared/types.ts";

// 백그라운드 파일 작업 (T2.6, ADR 013). 복사/이동/삭제/업로드/압축은 gateway 프로세스 안에서 돌고,
// 진행률은 SSE(ctx.publish("task"))로 보내며, AbortSignal로 취소한다.
// pg-boss를 쓰지 않는 이유: 즉시 시작해야 하고(폴링 지연 없음), 업로드 스트림과 취소 신호를 프로세스 안에서 다뤄야 하며,
// 재시작 뒤 이어서 할 수 없는 작업이기 때문이다.

export interface TaskHandle {
  readonly id: string;
  readonly signal: AbortSignal;
  setTotal: (items: number, bytes: number) => void;
  addDone: (items: number, bytes?: number) => void;
  addBytes: (bytes: number) => void;
  setCurrent: (name: string | null) => void;
  skip: () => void;
  touchDir: (dir: string) => void;
}

const PUBLISH_INTERVAL_MS = 250;
const KEEP_FINISHED_MS = 10 * 60_000;
const MAX_TASKS = 100;

export class TaskManager {
  readonly #tasks = new Map<
    string,
    { info: TaskInfo; ctrl: AbortController; lastPublish: number }
  >();
  readonly #publish: (task: TaskInfo) => void;

  constructor(publish: (task: TaskInfo) => void) {
    this.#publish = publish;
  }

  list(): TaskInfo[] {
    this.#prune();
    return [...this.#tasks.values()]
      .map((t) => t.info)
      .toSorted((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): TaskInfo | undefined {
    return this.#tasks.get(id)?.info;
  }

  /** 작업을 만들고 바로 시작한다. run이 끝나면 상태가 done/failed/cancelled가 된다. */
  start(
    kind: TaskKind,
    title: string,
    run: (h: TaskHandle) => Promise<void>,
    opts: { onFinish?: (info: TaskInfo) => void } = {},
  ): TaskInfo {
    const handle = this.create(kind, title);
    const entry = this.#tasks.get(handle.id);
    if (entry === undefined) throw new Error("task not found");
    void run(handle)
      .then(
        () => this.finish(handle.id, "done"),
        (err: unknown) => {
          if (entry.ctrl.signal.aborted) this.finish(handle.id, "cancelled");
          else this.finish(handle.id, "failed", errorText(err));
        },
      )
      .then(() => opts.onFinish?.(entry.info));
    return entry.info;
  }

  /** 수동으로 끝내는 작업 (업로드처럼 여러 요청에 걸친 작업) */
  create(kind: TaskKind, title: string): TaskHandle {
    this.#prune();
    const id = randomUUID();
    const ctrl = new AbortController();
    const info: TaskInfo = {
      id,
      kind,
      title,
      state: "running",
      done: 0,
      total: 0,
      bytesDone: 0,
      bytesTotal: 0,
      current: null,
      error: null,
      skipped: 0,
      createdAt: Date.now(),
      finishedAt: null,
      dirs: [],
    };
    const entry = { info, ctrl, lastPublish: 0 };
    this.#tasks.set(id, entry);
    this.#publish(info);
    const tick = () => this.#maybePublish(id);
    return {
      id,
      signal: ctrl.signal,
      setTotal: (items, bytes) => {
        info.total = items;
        info.bytesTotal = bytes;
        tick();
      },
      addDone: (items, bytes = 0) => {
        info.done += items;
        info.bytesDone += bytes;
        tick();
      },
      addBytes: (bytes) => {
        info.bytesDone += bytes;
        tick();
      },
      setCurrent: (name) => {
        info.current = name;
        tick();
      },
      skip: () => {
        info.skipped++;
      },
      touchDir: (dir) => {
        if (!info.dirs.includes(dir) && info.dirs.length < 50) info.dirs.push(dir);
      },
    };
  }

  finish(id: string, state: "done" | "failed" | "cancelled", error?: string): void {
    const entry = this.#tasks.get(id);
    if (entry === undefined || entry.info.state !== "running") return;
    entry.info.state = state;
    entry.info.error = error ?? null;
    entry.info.current = null;
    entry.info.finishedAt = Date.now();
    this.#publish({ ...entry.info });
  }

  cancel(id: string): boolean {
    const entry = this.#tasks.get(id);
    if (entry === undefined || entry.info.state !== "running") return false;
    entry.ctrl.abort(new Error("cancelled"));
    return true;
  }

  /** 끝난 작업을 목록에서 지운다 */
  clearFinished(): void {
    for (const [id, t] of this.#tasks) if (t.info.state !== "running") this.#tasks.delete(id);
  }

  cancelAll(): void {
    for (const t of this.#tasks.values()) t.ctrl.abort(new Error("shutdown"));
  }

  #maybePublish(id: string) {
    const entry = this.#tasks.get(id);
    if (entry === undefined) return;
    const now = Date.now();
    if (now - entry.lastPublish < PUBLISH_INTERVAL_MS) return;
    entry.lastPublish = now;
    this.#publish({ ...entry.info });
  }

  #prune() {
    const now = Date.now();
    for (const [id, t] of this.#tasks) {
      if (t.info.finishedAt !== null && now - t.info.finishedAt > KEEP_FINISHED_MS) {
        this.#tasks.delete(id);
      }
    }
    while (this.#tasks.size >= MAX_TASKS) {
      const oldest = [...this.#tasks.entries()].find(([, t]) => t.info.state !== "running");
      if (oldest === undefined) break;
      this.#tasks.delete(oldest[0]);
    }
  }
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    if ("code" in err && typeof err.code === "string") {
      const known: Record<string, string> = {
        ENOSPC: "디스크 공간이 부족합니다",
        EACCES: "권한이 없습니다",
        EPERM: "권한이 없습니다",
        ENOENT: "파일이나 폴더가 없습니다",
        EEXIST: "이미 있습니다",
        ENOTEMPTY: "폴더가 비어 있지 않습니다",
        EBUSY: "사용 중인 파일입니다",
        ENOTDIR: "폴더가 아닙니다",
        EISDIR: "폴더입니다",
        EINVAL: "잘못된 요청입니다",
        ELOOP: "심볼릭 링크가 순환합니다",
        ENAMETOOLONG: "이름이 너무 깁니다",
      };
      // 시스템 오류 메시지에는 디스크 경로가 들어 있으므로 코드만 보여 준다
      return known[err.code] ?? `파일 작업에 실패했습니다 (${err.code})`;
    }
    return err.message;
  }
  return String(err);
}
