import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractTags, extractWikilinks, noteTitle, splitFrontmatter } from "@desk/markdown/parse";
import { walk } from "@desk/module-files/fs-utils";
import { resolveSafePath } from "@desk/module-files/safe-path";
import { normalizeVirtualPath, RESERVED_DIR } from "@desk/module-files/shared/paths";
import type { NoteIndex, NoteMeta } from "../shared/types.ts";

// 볼트 접근 (T2.24): 볼트 기준 상대 경로를 파일 볼륨 가상 경로로 바꾸고 files의 resolveSafePath로 검증한다.

export const NOTE_EXT = /\.(md|markdown)$/i;
export const MAX_NOTE_BYTES = 5 * 1024 * 1024;
const MAX_INDEX_NOTES = 10_000;
const MAX_INDEX_FILES = 50_000;

export class VaultError extends Error {
  override name = "VaultError";
  readonly kind: "not-note" | "conflict" | "too-large";
  constructor(kind: VaultError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

export function etagOf(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 20);
}

/**
 * 메모 경로 → 파일 볼륨 가상 경로. `/`로 시작하면 파일 볼륨 절대 경로(볼트 밖 .md를 파일 관리자에서 열 때),
 * 아니면 볼트 기준 상대 경로다. `..`은 normalizeVirtualPath가 거부하므로 상대 경로로 볼트 밖에 나갈 수 없고,
 * 어느 쪽이든 최종 디스크 경로는 resolveSafePath가 파일 볼륨 하위인지 다시 검사한다.
 */
export function vaultVirtual(vault: string, rel: string): string {
  const v = normalizeVirtualPath(vault);
  const r = normalizeVirtualPath(rel);
  if (rel.startsWith("/")) return r;
  if (r === "/") return v;
  return v === "/" ? r : `${v}${r}`;
}

interface CacheEntry {
  mtime: number;
  size: number;
  meta: NoteMeta;
}

export class Vault {
  readonly #root: string;
  readonly #cache = new Map<string, CacheEntry>();

  constructor(root: string) {
    this.#root = root;
  }

  /** 파일 볼륨 루트 (디스크 경로) */
  get root(): string {
    return this.#root;
  }

  async resolve(
    vault: string,
    rel: string,
    opts: { mustExist?: boolean; agentWrite?: boolean } = {},
  ) {
    return resolveSafePath(this.#root, vaultVirtual(vault, rel), opts);
  }

  async read(vault: string, rel: string) {
    if (!NOTE_EXT.test(rel))
      throw new VaultError("not-note", "마크다운 파일(.md)만 열 수 있습니다");
    const r = await this.resolve(vault, rel, { mustExist: true });
    const s = await stat(r.real);
    if (!s.isFile()) throw new VaultError("not-note", "파일이 아닙니다");
    if (s.size > MAX_NOTE_BYTES) throw new VaultError("too-large", "메모가 너무 큽니다 (5MB 초과)");
    const buf = await readFile(r.real);
    return { content: buf.toString("utf8"), etag: etagOf(buf), mtime: Math.round(s.mtimeMs) };
  }

  /** 디스크의 현재 etag (없으면 null) */
  async currentEtag(vault: string, rel: string): Promise<string | null> {
    const r = await this.resolve(vault, rel);
    if (!r.exists) return null;
    return etagOf(await readFile(r.real));
  }

  /**
   * 저장 (T2.29). baseEtag가 디스크의 현재 내용과 다르면 conflict (다른 곳에서 수정됨).
   * baseEtag=null은 새 파일 만들기이며, 이미 있으면 conflict.
   * 같은 볼륨의 임시 파일에 쓴 뒤 rename으로 바꿔 끼운다 (중간 상태가 SMB에 보이지 않는다).
   */
  async write(
    vault: string,
    rel: string,
    content: string,
    baseEtag: string | null,
    opts: { agentWrite?: boolean } = {},
  ) {
    if (!NOTE_EXT.test(rel))
      throw new VaultError("not-note", "마크다운 파일(.md)만 저장할 수 있습니다");
    if (Buffer.byteLength(content) > MAX_NOTE_BYTES)
      throw new VaultError("too-large", "메모가 너무 큽니다 (5MB 초과)");
    const r = await this.resolve(vault, rel, opts);
    const current = r.exists ? etagOf(await readFile(r.real)) : null;
    if (current !== baseEtag) {
      throw new VaultError(
        "conflict",
        current === null ? "파일이 삭제되었습니다" : "다른 곳에서 수정된 파일입니다",
      );
    }
    await mkdir(path.dirname(r.real), { recursive: true });
    const tmpDir = path.join(this.#root, RESERVED_DIR, "tmp");
    await mkdir(tmpDir, { recursive: true });
    const tmp = path.join(tmpDir, `${randomUUID()}.md`);
    await writeFile(tmp, content, "utf8");
    try {
      await rename(tmp, r.real);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    const s = await stat(r.real);
    return { etag: etagOf(content), mtime: Math.round(s.mtimeMs) };
  }

  /** 첨부 저장 (T2.28). 겹치지 않는 이름을 골라 볼트 상대 경로를 돌려준다 */
  async saveAttachment(vault: string, folder: string, name: string, data: Buffer): Promise<string> {
    const dir = await this.resolve(vault, folder);
    await mkdir(dir.real, { recursive: true });
    const dot = name.lastIndexOf(".");
    const stemPart = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? name : `${stemPart} ${n}${ext}`;
      const rel = `${folder}/${candidate}`;
      const target = await this.resolve(vault, rel);
      if (target.exists) continue;
      await writeFile(target.real, data, { flag: "wx" });
      return rel;
    }
    throw new Error("첨부 이름을 정하지 못했습니다");
  }

  /** 볼트 색인 (T2.25 트리, T2.31 백링크, T2.32 태그, T2.33 그래프) */
  async index(vault: string, attachmentsFolder: string): Promise<NoteIndex> {
    const v = normalizeVirtualPath(vault);
    const base = await resolveSafePath(this.#root, v);
    const notes: NoteMeta[] = [];
    const files: string[] = [];
    const folders: string[] = [];
    let partial = false;
    if (!base.exists) {
      return { vault: v, attachmentsFolder, notes, files, folders, partial };
    }
    const seen = new Set<string>();
    for await (const w of walk(this.#root, base.real, { skipNames: new Set([RESERVED_DIR]) })) {
      if (w.rel === "") continue;
      const rel = w.rel.normalize("NFC");
      // 숨김 폴더(.obsidian, .trash 등)는 건너뛴다
      if (rel.split("/").some((seg) => seg.startsWith("."))) continue;
      if (w.stats.isDirectory()) {
        folders.push(rel);
        continue;
      }
      if (!w.stats.isFile()) continue;
      if (files.length >= MAX_INDEX_FILES) {
        partial = true;
        break;
      }
      files.push(rel);
      if (!NOTE_EXT.test(rel)) continue;
      if (notes.length >= MAX_INDEX_NOTES) {
        partial = true;
        continue;
      }
      seen.add(rel);
      const cached = this.#cache.get(rel);
      if (
        cached !== undefined &&
        cached.mtime === w.stats.mtimeMs &&
        cached.size === w.stats.size
      ) {
        notes.push(cached.meta);
        continue;
      }
      let text = "";
      if (w.stats.size <= MAX_NOTE_BYTES) {
        text = await readFile(w.real, "utf8").catch(() => "");
      }
      const fm = splitFrontmatter(text);
      const links = new Set(
        extractWikilinks(fm.body)
          .map((l) => l.target)
          .filter((t) => t !== ""),
      );
      for (const m of fm.body.matchAll(/\]\(([^)\s]+\.md)\)/gi)) {
        const href = m[1] ?? "";
        if (!/^[a-z]+:/i.test(href)) links.add(safeDecode(href));
      }
      const meta: NoteMeta = {
        path: rel,
        title: noteTitle(rel, fm),
        mtime: Math.round(w.stats.mtimeMs),
        size: w.stats.size,
        tags: extractTags(fm.body, fm.data),
        links: [...links],
      };
      this.#cache.set(rel, { mtime: w.stats.mtimeMs, size: w.stats.size, meta });
      notes.push(meta);
    }
    for (const k of this.#cache.keys()) if (!seen.has(k)) this.#cache.delete(k);
    notes.sort((a, b) => byName(a.path, b.path));
    return {
      vault: v,
      attachmentsFolder,
      notes,
      files: files.toSorted(byName),
      folders: folders.toSorted(byName),
      partial,
    };
  }
}

const byName = (a: string, b: string) => a.localeCompare(b, "ko", { numeric: true });

function safeDecode(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}
