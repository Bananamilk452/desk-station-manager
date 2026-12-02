import { resolveWikilink } from "@desk/markdown/parse";
import type { NoteIndex } from "../shared/types.ts";

// 노트 사이의 링크 관계 (T2.31 백링크, T2.33 그래프). 해석은 옵시디언 규칙(resolveWikilink)을 따른다.

export interface NoteGraph {
  /** 노트 → 그 노트가 가리키는 노트 */
  outgoing: Map<string, Set<string>>;
  /** 노트 → 그 노트를 가리키는 노트 */
  incoming: Map<string, Set<string>>;
  /** 없는 노트를 가리키는 링크 (노트 → 대상 이름) */
  unresolved: Map<string, Set<string>>;
}

export function buildGraph(index: NoteIndex): NoteGraph {
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  const unresolved = new Map<string, Set<string>>();
  const notePaths = new Set(index.notes.map((n) => n.path));
  for (const n of index.notes) {
    const out = new Set<string>();
    for (const link of n.links) {
      const target = resolveWikilink(stripRelative(link, n.path), index.files, n.path);
      if (target !== null && notePaths.has(target)) {
        if (target !== n.path) out.add(target);
      } else if (target === null) {
        const u = unresolved.get(n.path) ?? new Set<string>();
        u.add(link);
        unresolved.set(n.path, u);
      }
    }
    outgoing.set(n.path, out);
    for (const t of out) {
      const inc = incoming.get(t) ?? new Set<string>();
      inc.add(n.path);
      incoming.set(t, inc);
    }
  }
  return { outgoing, incoming, unresolved };
}

/** 마크다운 상대 링크(`../a.md`)를 볼트 기준 경로로 */
export function stripRelative(link: string, from: string): string {
  if (!link.startsWith("./") && !link.startsWith("../")) return link;
  const parts = from.split("/").slice(0, -1);
  for (const seg of link.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** 태그별 노트 수 */
export function tagCounts(index: NoteIndex): Array<{ tag: string; count: number }> {
  const m = new Map<string, number>();
  for (const n of index.notes) for (const t of n.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m]
    .map(([tag, count]) => ({ tag, count }))
    .toSorted((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "ko"));
}

export interface TreeFolder {
  name: string;
  path: string;
  folders: TreeFolder[];
  notes: Array<{ name: string; path: string; title: string }>;
}

/** 폴더 트리 (T2.25) */
export function buildTree(index: NoteIndex, filterTag: string | null, query: string): TreeFolder {
  const root: TreeFolder = { name: "", path: "", folders: [], notes: [] };
  const folderAt = (path: string): TreeFolder => {
    if (path === "") return root;
    let cur = root;
    let acc = "";
    for (const seg of path.split("/")) {
      acc = acc === "" ? seg : `${acc}/${seg}`;
      let next = cur.folders.find((f) => f.path === acc);
      if (next === undefined) {
        next = { name: seg, path: acc, folders: [], notes: [] };
        cur.folders.push(next);
      }
      cur = next;
    }
    return cur;
  };
  const q = query.trim().toLowerCase();
  const filtering = filterTag !== null || q !== "";
  // 첨부 폴더는 메모 목록에 보이지 않게 한다
  const att = index.attachmentsFolder;
  const isAttachments = (p: string) => p === att || p.startsWith(`${att}/`);
  if (!filtering) for (const f of index.folders) if (!isAttachments(f)) folderAt(f);
  for (const n of index.notes) {
    if (filterTag !== null && !n.tags.includes(filterTag)) continue;
    if (q !== "" && !n.path.toLowerCase().includes(q) && !n.title.toLowerCase().includes(q))
      continue;
    const slash = n.path.lastIndexOf("/");
    const dir = slash < 0 ? "" : n.path.slice(0, slash);
    const name = n.path.slice(slash + 1).replace(/\.(md|markdown)$/i, "");
    folderAt(dir).notes.push({ name, path: n.path, title: n.title });
  }
  const sortRec = (f: TreeFolder) => {
    f.folders.sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }));
    f.notes.sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }));
    f.folders.forEach(sortRec);
  };
  sortRec(root);
  return root;
}
