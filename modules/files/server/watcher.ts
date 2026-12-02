import path from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { isReservedPath, parentPath, RESERVED_DIR } from "../shared/paths.ts";
import type { ChangedEvent } from "../shared/types.ts";
import { rootRealPath, toVirtualPath } from "./safe-path.ts";

// 변경 감지 (T2.11). SMB/터미널 등 웹 밖에서 바뀐 파일도 잡아서
// 1) 브라우저에 `changed` 이벤트를 보내고 (목록 새로고침, notes 외부 수정 알림 T2.30)
// 2) 인덱싱 작업(`files.index`)을 큐에 넣는다. 소비자(검색 커넥터)는 5단계에서 붙는다.

type FsEvent = ChangedEvent["paths"][number]["event"];

const DEBOUNCE_MS = 300;
const MAX_BATCH = 500;

export interface WatcherOptions {
  root: string;
  usePolling: boolean;
  onBatch: (batch: ChangedEvent) => void;
  onError: (err: unknown) => void;
}

export class FileWatcher {
  #watcher: FSWatcher | null = null;
  #pending = new Map<string, FsEvent>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #opts: WatcherOptions;

  constructor(opts: WatcherOptions) {
    this.#opts = opts;
  }

  async start(): Promise<void> {
    const rootReal = await rootRealPath(this.#opts.root);
    this.#watcher = watch(rootReal, {
      ignoreInitial: true,
      followSymlinks: false,
      usePolling: this.#opts.usePolling,
      interval: 2000,
      atomic: true,
      ignored: (p: string) =>
        (path.relative(rootReal, path.resolve(p)).split(path.sep)[0] ?? "").toLowerCase() ===
        RESERVED_DIR,
    });
    for (const ev of ["add", "change", "unlink", "addDir", "unlinkDir"] as const) {
      this.#watcher.on(ev, (p: string) => void this.#queue(ev, p));
    }
    this.#watcher.on("error", (err) => this.#opts.onError(err));
    await new Promise<void>((resolve) => this.#watcher?.once("ready", () => resolve()));
  }

  async #queue(event: FsEvent, real: string) {
    const virtual = await toVirtualPath(this.#opts.root, real);
    if (virtual === null || virtual === "/" || isReservedPath(virtual)) return;
    this.#pending.set(virtual, event);
    if (this.#pending.size >= MAX_BATCH) this.#flush();
    else if (this.#timer === null) this.#timer = setTimeout(() => this.#flush(), DEBOUNCE_MS);
  }

  #flush() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#pending.size === 0) return;
    const paths = [...this.#pending].map(([p, event]) => ({ path: p, event }));
    this.#pending = new Map();
    const dirs = [...new Set(paths.map((p) => parentPath(p.path)))];
    this.#opts.onBatch({ dirs, paths });
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#watcher?.close();
    this.#watcher = null;
  }
}
