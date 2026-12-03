import { lstat, opendir, readFile } from "node:fs/promises";
import path from "node:path";
import type { IndexDocInput, SearchConnectorDef } from "@desk/module-sdk/server";
import { previewKindOf } from "../shared/kinds.ts";
import type { ChangedEvent } from "../shared/types.ts";
import { baseName, extName, isReservedPath, parentPath, RESERVED_DIR } from "../shared/paths.ts";
import { resolveSafePath } from "./safe-path.ts";

// files 검색 커넥터 (T5.7, ADR 027). 모든 파일/폴더의 이름과 경로, 텍스트/코드 파일의 내용을 넣는다.
// `.md` 내용은 notes 커넥터가 맡는다 (같은 문서가 두 번 나오지 않게, 파일 이름은 여기서도 찾힌다).

/** 이보다 큰 텍스트 파일은 이름만 넣는다 */
export const MAX_TEXT_BYTES = 512 * 1024;
const SCAN_BATCH = 200;
/** 전체 훑기 상한 (아주 큰 볼륨에서 무한정 걸리지 않게) */
const MAX_SCAN_ENTRIES = 200_000;

function isTextContent(name: string): boolean {
  const kind = previewKindOf(name);
  return (kind === "text" || kind === "code") && extName(name) !== "";
}

/** 바이너리로 보이면(NUL 포함) 버린다 */
function decodeText(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  return buf.toString("utf8");
}

export function filesConnector(root: string): SearchConnectorDef {
  return {
    source: "file",
    scan: async function* () {
      const stack = ["/"];
      let batch: string[] = [];
      let total = 0;
      while (stack.length > 0 && total < MAX_SCAN_ENTRIES) {
        const dir = stack.pop() ?? "/";
        let resolved;
        try {
          resolved = await resolveSafePath(root, dir, { mustExist: true });
        } catch {
          continue;
        }
        let handle;
        try {
          handle = await opendir(resolved.real);
        } catch {
          continue;
        }
        for await (const ent of handle) {
          if (dir === "/" && ent.name.toLowerCase() === RESERVED_DIR) continue;
          // 심볼릭 링크는 따라가지 않는다 (볼륨 밖/순환 방지)
          if (ent.isSymbolicLink()) continue;
          const p = dir === "/" ? `/${ent.name}` : `${dir}/${ent.name}`;
          if (ent.isDirectory()) stack.push(p);
          else if (!ent.isFile()) continue;
          batch.push(p);
          total++;
          if (batch.length >= SCAN_BATCH) {
            yield batch;
            batch = [];
          }
        }
      }
      if (batch.length > 0) yield batch;
    },
    load: async (paths) => {
      const out: IndexDocInput[] = [];
      for (const p of paths) {
        const doc = await loadOne(root, p).catch(() => null);
        if (doc !== null) out.push(doc);
      }
      return out;
    },
  };
}

async function loadOne(root: string, p: string): Promise<IndexDocInput | null> {
  if (isReservedPath(p)) return null;
  const r = await resolveSafePath(root, p, { mustExist: true, follow: false });
  const st = await lstat(r.real);
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) return null;
  const name = baseName(r.virtual);
  const isDir = st.isDirectory();
  let text = "";
  if (!isDir && st.size <= MAX_TEXT_BYTES && isTextContent(name)) {
    text = decodeText(await readFile(r.real)) ?? "";
  }
  const parent = parentPath(r.virtual);
  return {
    externalId: r.virtual,
    // 폴더는 그 폴더를, 파일은 들어 있는 폴더를 연다
    uri: `/app/files?path=${encodeURIComponent(isDir ? r.virtual : parent)}`,
    title: name,
    body: text === "" ? r.virtual : `${r.virtual}\n${text}`,
    updatedAt: st.mtime.toISOString(),
    meta: {
      path: r.virtual,
      isDir,
      ...(isDir ? {} : { size: st.size, ext: extName(name) }),
    },
  };
}

/** 감시자 배치 → 검색 인덱스 변경 알림. 폴더가 지워지면 그 아래 문서를 모두 지운다 */
export function searchChangesOf(batch: ChangedEvent): {
  changed: string[];
  removedDirs: string[];
  notes: string[];
} {
  const changed: string[] = [];
  const removedDirs: string[] = [];
  const notes: string[] = [];
  for (const { path: p, event } of batch.paths) {
    changed.push(p);
    if (event === "unlinkDir") removedDirs.push(p);
    if (path.posix.extname(p).toLowerCase() === ".md") notes.push(p);
  }
  return { changed, removedDirs, notes };
}
