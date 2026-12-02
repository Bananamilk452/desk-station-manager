import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { baseName, parentPath, RESERVED_DIR } from "../shared/paths.ts";
import type { ConflictPolicy, TrashItem } from "../shared/types.ts";
import { entryType, measure, pathExists, resolveConflict } from "./fs-utils.ts";
import { isErrno, resolveSafePath } from "./safe-path.ts";

// 휴지통 (T2.7). 파일 볼륨 안의 `.desk/trash/<id>/<원래 이름>`으로 옮기고, `<id>.json`에 원래 위치를 적는다.
// 같은 볼륨 안이라 이동은 rename 한 번이고, SMB에서는 `.desk`를 숨긴다 (veto files).

const metaSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  originalPath: z.string(),
  deletedAt: z.number(),
  type: z.enum(["dir", "file", "symlink", "other"]),
  size: z.number(),
});

export class Trash {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  dir(): string {
    return path.join(this.#root, RESERVED_DIR, "trash");
  }

  async #ensure(): Promise<string> {
    const d = this.dir();
    await mkdir(d, { recursive: true });
    return d;
  }

  /** 항목을 휴지통으로 옮긴다 (링크는 링크 자체를 옮긴다) */
  async put(virtualPath: string): Promise<TrashItem> {
    const src = await resolveSafePath(this.#root, virtualPath, { follow: false, mustExist: true });
    if (src.virtual === "/") throw new Error("루트는 삭제할 수 없습니다");
    const s = await lstat(src.real);
    const size = s.isDirectory()
      ? (await measure(this.#root, [src.real], { limit: 50_000 })).bytes
      : s.size;
    const id = randomUUID();
    const d = await this.#ensure();
    await mkdir(path.join(d, id));
    const item: TrashItem = {
      id,
      name: baseName(src.virtual),
      originalPath: src.virtual,
      deletedAt: Date.now(),
      type: entryType(s),
      size,
    };
    await writeFile(path.join(d, `${id}.json`), JSON.stringify(item));
    try {
      await rename(src.real, path.join(d, id, item.name));
    } catch (err) {
      await rm(path.join(d, `${id}.json`), { force: true });
      await rm(path.join(d, id), { recursive: true, force: true });
      throw err;
    }
    return item;
  }

  async list(): Promise<TrashItem[]> {
    const d = this.dir();
    let names: string[];
    try {
      names = await readdir(d);
    } catch (err) {
      if (isErrno(err, "ENOENT")) return [];
      throw err;
    }
    const items: TrashItem[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      try {
        const parsed = metaSchema.safeParse(JSON.parse(await readFile(path.join(d, n), "utf8")));
        if (parsed.success && (await pathExists(this.#itemPath(parsed.data))))
          items.push(parsed.data);
      } catch {
        // 깨진 메타 파일은 무시한다
      }
    }
    return items.toSorted((a, b) => b.deletedAt - a.deletedAt);
  }

  async get(id: string): Promise<TrashItem | null> {
    if (!z.uuid().safeParse(id).success) return null;
    try {
      const raw: unknown = JSON.parse(await readFile(path.join(this.dir(), `${id}.json`), "utf8"));
      const parsed = metaSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  #itemPath(item: TrashItem): string {
    return path.join(this.dir(), item.id, item.name);
  }

  /** 원래 위치로 되돌린다. 부모 폴더가 없으면 만든다. 돌아간 가상 경로(또는 건너뜀 null) */
  async restore(id: string, policy: ConflictPolicy): Promise<string | null> {
    const item = await this.get(id);
    if (item === null) throw new Error("휴지통 항목을 찾을 수 없습니다");
    const parent = await resolveSafePath(this.#root, parentPath(item.originalPath));
    await mkdir(parent.real, { recursive: true });
    const target = await resolveSafePath(this.#root, item.originalPath, { follow: false });
    const decided = await resolveConflict(target.real, policy);
    if (decided === null) return null;
    if (decided.replace) await rm(decided.dest, { recursive: true, force: true });
    await rename(this.#itemPath(item), decided.dest);
    await this.#drop(id);
    return path.basename(decided.dest) === item.name
      ? item.originalPath
      : `${parentPath(item.originalPath).replace(/\/$/, "")}/${path.basename(decided.dest)}`;
  }

  /** 영구 삭제 (되돌릴 수 없음: UI에서 확인 후 호출) */
  async remove(id: string): Promise<boolean> {
    const item = await this.get(id);
    if (item === null) return false;
    await this.#drop(id);
    return true;
  }

  async #drop(id: string): Promise<void> {
    await rm(path.join(this.dir(), id), { recursive: true, force: true });
    await rm(path.join(this.dir(), `${id}.json`), { force: true });
  }

  /** 비우기. olderThan(ms)을 주면 그보다 오래된 것만 */
  async empty(opts: { olderThan?: number; signal?: AbortSignal; onItem?: () => void } = {}) {
    const items = await this.list();
    let removed = 0;
    for (const item of items) {
      opts.signal?.throwIfAborted();
      if (opts.olderThan !== undefined && Date.now() - item.deletedAt < opts.olderThan) continue;
      await this.#drop(item.id);
      removed++;
      opts.onItem?.();
    }
    return removed;
  }
}
