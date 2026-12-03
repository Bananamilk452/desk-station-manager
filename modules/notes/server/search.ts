import { readFile, stat } from "node:fs/promises";
import { extractTags, noteTitle, splitFrontmatter } from "@desk/markdown/parse";
import { isSameOrInside, normalizeVirtualPath } from "@desk/module-files/shared/paths";
import type { IndexDocInput, SearchConnectorDef } from "@desk/module-sdk/server";
import { MAX_NOTE_BYTES, vaultVirtual, type Vault } from "./vault.ts";

// notes 검색 커넥터 (T5.7, ADR 027). externalId는 파일 볼륨 가상 경로(`/Notes/a.md`)라서
// files 감시자가 `.md` 변경을 그대로 알릴 수 있다. 볼트 밖의 `.md`는 넣지 않는다.

const NOTE = /\.md$/i;
const BATCH = 200;

export function notesConnector(
  vault: Vault,
  settings: () => Promise<{ vaultPath: string; attachmentsFolder: string }>,
): SearchConnectorDef {
  return {
    source: "note",
    scan: async function* () {
      const s = await settings();
      const index = await vault.index(s.vaultPath, s.attachmentsFolder);
      const all = index.notes.map((n) => vaultVirtual(s.vaultPath, n.path));
      for (let i = 0; i < all.length; i += BATCH) yield all.slice(i, i + BATCH);
    },
    load: async (paths) => {
      const s = await settings();
      const root = normalizeVirtualPath(s.vaultPath);
      const out: IndexDocInput[] = [];
      for (const p of paths) {
        if (!NOTE.test(p)) continue;
        let virtual: string;
        try {
          virtual = normalizeVirtualPath(p);
        } catch {
          continue;
        }
        if (!isSameOrInside(root, virtual)) continue;
        // 숨김 폴더(.obsidian 등)는 볼트 색인과 같게 뺀다
        if (virtual.split("/").some((seg) => seg.startsWith("."))) continue;
        const doc = await loadNote(vault, virtual).catch(() => null);
        if (doc !== null) out.push(doc);
      }
      return out;
    },
  };
}

async function loadNote(vault: Vault, virtual: string): Promise<IndexDocInput | null> {
  const r = await vault.resolve("/", virtual, { mustExist: true });
  const st = await stat(r.real);
  if (!st.isFile() || st.size > MAX_NOTE_BYTES) return null;
  const text = await readFile(r.real, "utf8");
  const fm = splitFrontmatter(text);
  const tags = extractTags(fm.body, fm.data);
  const title = noteTitle(virtual.split("/").pop() ?? virtual, fm);
  return {
    externalId: virtual,
    uri: `/app/notes?path=${encodeURIComponent(virtual)}`,
    title,
    body: tags.length > 0 ? `${fm.body}\n${tags.map((t) => `#${t}`).join(" ")}` : fm.body,
    updatedAt: st.mtime.toISOString(),
    meta: { path: virtual, tags },
  };
}
