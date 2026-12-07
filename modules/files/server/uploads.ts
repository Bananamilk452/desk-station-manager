import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { joinPath, RESERVED_DIR } from "../shared/paths.ts";
import type { ConflictPolicy } from "../shared/types.ts";
import { resolveConflict } from "./fs-utils.ts";
import { resolveSafePath } from "./safe-path.ts";
import { fromWebStream } from "./streams.ts";
import type { TaskHandle, TaskManager } from "./tasks.ts";

// 청크 업로드 (T2.4, ADR 013). tus 대신 단순한 자체 프로토콜을 쓴다:
//   POST   /uploads                 { dir, name, size, conflict, lastModified } → { id, chunkSize, received }
//   PUT    /uploads/:id?offset=N    본문 = 원시 바이트 (offset은 지금까지 받은 크기와 같아야 한다)
//   GET    /uploads/:id             → { received }  (끊긴 뒤 이어 올리기)
//   POST   /uploads/:id/complete    → 충돌 정책을 적용해 최종 위치로 옮긴다
//   DELETE /uploads/:id             → 취소
// 임시 파일은 같은 볼륨의 `.desk/uploads`에 두어 완료 시 rename 한 번으로 끝낸다.

export const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_CHUNK = 64 * 1024 * 1024;
const IDLE_TIMEOUT_MS = 6 * 60 * 60_000;

interface Session {
  id: string;
  dir: string;
  name: string;
  size: number;
  received: number;
  conflict: ConflictPolicy;
  lastModified: number | null;
  temp: string;
  task: TaskHandle;
  busy: boolean;
  touchedAt: number;
}

export class UploadError extends Error {
  override name = "UploadError";
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

export class Uploads {
  readonly #root: string;
  readonly #tasks: TaskManager;
  readonly #sessions = new Map<string, Session>();

  constructor(root: string, tasks: TaskManager) {
    this.#root = root;
    this.#tasks = tasks;
  }

  #tempDir(): string {
    return path.join(this.#root, RESERVED_DIR, "uploads");
  }

  async create(input: {
    dir: string;
    name: string;
    size: number;
    conflict: ConflictPolicy;
    lastModified?: number | undefined;
  }) {
    this.#expire();
    const dir = await resolveSafePath(this.#root, input.dir, { mustExist: true });
    if (!(await stat(dir.real)).isDirectory()) throw new UploadError(400, "폴더가 아닙니다");
    // 최종 경로도 미리 검증한다 (이름 규칙, 루트 하위)
    await resolveSafePath(this.#root, joinPath(dir.virtual, input.name), { follow: false });
    await mkdir(this.#tempDir(), { recursive: true });
    const id = randomUUID();
    const task = this.#tasks.create("upload", input.name);
    task.setTotal(1, input.size);
    task.touchDir(dir.virtual);
    const session: Session = {
      id,
      dir: dir.virtual,
      name: input.name,
      size: input.size,
      received: 0,
      conflict: input.conflict,
      lastModified: input.lastModified ?? null,
      temp: path.join(this.#tempDir(), `${id}.part`),
      task,
      busy: false,
      touchedAt: Date.now(),
    };
    // 작업 패널에서 취소하면 세션도 정리한다
    task.signal.addEventListener("abort", () => void this.#drop(id, false));
    this.#sessions.set(id, session);
    return { id, chunkSize: CHUNK_SIZE, received: 0, size: input.size, taskId: task.id };
  }

  #get(id: string): Session {
    const s = this.#sessions.get(id);
    if (s === undefined) throw new UploadError(404, "업로드 세션이 없거나 취소되었습니다");
    s.touchedAt = Date.now();
    return s;
  }

  status(id: string) {
    const s = this.#get(id);
    return { id, received: s.received, size: s.size, chunkSize: CHUNK_SIZE, taskId: s.task.id };
  }

  async append(id: string, offset: number, body: ReadableStream<Uint8Array> | null) {
    const s = this.#get(id);
    if (s.busy) throw new UploadError(409, "같은 업로드의 다른 청크를 처리 중입니다");
    if (offset !== s.received)
      throw new UploadError(409, `offset이 맞지 않습니다 (받은 크기 ${s.received})`);
    if (body === null) throw new UploadError(400, "본문이 없습니다");
    s.busy = true;
    let written = 0;
    const limit = Math.min(MAX_CHUNK, s.size - s.received);
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        written += chunk.length;
        if (written > limit) cb(new UploadError(400, "선언한 크기보다 많이 보냈습니다"));
        else {
          s.task.addBytes(chunk.length);
          cb(null, chunk);
        }
      },
    });
    try {
      await pipeline(
        fromWebStream(body),
        counter,
        createWriteStream(s.temp, { flags: s.received === 0 ? "w" : "r+", start: s.received }),
        { signal: s.task.signal },
      );
      s.received += written;
      return { received: s.received };
    } catch (err) {
      // 실패한 청크는 다시 보낼 수 있도록 받은 크기를 되돌린다
      s.task.addBytes(-written);
      throw err;
    } finally {
      s.busy = false;
    }
  }

  /** 최종 위치로 옮긴다. 건너뛰면 null. 덮어쓸 때는 바꾸기 전에 beforeReplace(가상 경로)를 부른다 (T11.4) */
  async complete(
    id: string,
    hooks: { beforeReplace?: (virtual: string) => Promise<void> } = {},
  ): Promise<string | null> {
    const s = this.#get(id);
    if (s.received !== s.size)
      throw new UploadError(409, `아직 다 받지 못했습니다 (${s.received}/${s.size})`);
    if (s.size === 0) await writeFile(s.temp, "");
    const target = await resolveSafePath(this.#root, joinPath(s.dir, s.name), { follow: false });
    const decided = await resolveConflict(target.real, s.conflict);
    if (decided === null) {
      s.task.skip();
      await this.#drop(id, true);
      return null;
    }
    if (decided.replace) {
      await hooks.beforeReplace?.(target.virtual);
      await rm(decided.dest, { recursive: true, force: true });
    }
    await rename(s.temp, decided.dest);
    if (s.lastModified !== null) {
      const t = new Date(s.lastModified);
      await utimes(decided.dest, t, t).catch(() => undefined);
    }
    s.task.addDone(1);
    this.#sessions.delete(id);
    this.#tasks.finish(s.task.id, "done");
    return joinPath(s.dir, path.basename(decided.dest));
  }

  async cancel(id: string): Promise<void> {
    const s = this.#get(id);
    this.#tasks.cancel(s.task.id);
    await this.#drop(id, false);
  }

  async #drop(id: string, done: boolean): Promise<void> {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    this.#sessions.delete(id);
    await rm(s.temp, { force: true });
    this.#tasks.finish(s.task.id, done ? "done" : "cancelled");
  }

  #expire() {
    const now = Date.now();
    for (const s of this.#sessions.values()) {
      if (now - s.touchedAt > IDLE_TIMEOUT_MS) void this.#drop(s.id, false);
    }
  }

  /** 시작 시 남은 임시 파일 정리 */
  async cleanup(): Promise<void> {
    await rm(this.#tempDir(), { recursive: true, force: true });
  }
}
