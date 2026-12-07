// 단일 아카이브 형식 (ADR 054): 압축하지 않은 tar 하나에
//   desk-archive.json   평문 매니페스트 (버전 확인용. 키/자격증명 없음)
//   repo/...            스냅샷 하나만 복사한 restic 저장소 (백업 암호로 암호화)
// 업로드한 아카이브는 풀기 전에 목록을 검사한다 🔒: 일반 파일/폴더만, 이름은 restic 저장소 구조만 허용한다.

export const ARCHIVE_MANIFEST = "desk-archive.json";
export const ARCHIVE_REPO_DIR = "repo";

const HEX64 = "[0-9a-f]{64}";
const NAME_RE = new RegExp(
  [
    "desk-archive\\.json",
    "repo/?",
    "repo/config",
    "repo/(?:keys|index|snapshots|locks|data)/?",
    `repo/(?:keys|index|snapshots|locks)/${HEX64}`,
    "repo/data/[0-9a-f]{2}/?",
    `repo/data/[0-9a-f]{2}/${HEX64}`,
  ]
    .map((p) => `(?:${p})`)
    .join("|"),
);

export function isAllowedArchiveName(name: string): boolean {
  return new RegExp(`^(?:${NAME_RE.source})$`).test(name);
}

export class ArchiveError extends Error {
  override name = "ArchiveError";
}

/**
 * `tar --list --verbose --numeric-owner` 한 줄을 검사한다. 형식:
 * `-rw-r--r-- 1000/1000  1234 2026-12-08 10:00 repo/config`
 * 일반 파일(`-`)과 폴더(`d`)만, 이름에 공백 없음(링크의 ` -> `도 여기서 걸린다).
 */
export function checkListingLine(line: string): {
  type: "file" | "dir";
  name: string;
  size: number;
} {
  const t = line.trim().split(/\s+/);
  if (t.length !== 6) throw new ArchiveError("아카이브 항목 형식이 올바르지 않습니다");
  const perm = t[0] ?? "";
  const sizeText = t[2] ?? "";
  const name = t[5] ?? "";
  const kind = perm[0];
  if (kind !== "-" && kind !== "d")
    throw new ArchiveError("아카이브에 링크나 특수 파일이 있습니다");
  if (!isAllowedArchiveName(name))
    throw new ArchiveError("아카이브에 허용되지 않은 경로가 있습니다");
  const size = Number(sizeText);
  if (!Number.isSafeInteger(size) || size < 0)
    throw new ArchiveError("아카이브 항목 크기가 올바르지 않습니다");
  const dirName = /^(?:repo|repo\/(?:keys|index|snapshots|locks|data)|repo\/data\/[0-9a-f]{2})\/?$/;
  if (kind === "d" && !dirName.test(name))
    throw new ArchiveError("아카이브 폴더 이름이 올바르지 않습니다");
  if (kind === "-" && (name.endsWith("/") || dirName.test(name)))
    throw new ArchiveError("아카이브 항목 형식이 올바르지 않습니다");
  return { type: kind === "d" ? "dir" : "file", name, size };
}

/** 목록 전체 확인: 매니페스트와 저장소 설정 파일이 있어야 한다 */
export class ListingChecker {
  private manifest = false;
  private config = false;
  private entries = 0;
  total = 0;

  add(line: string): void {
    if (line.trim() === "") return;
    const e = checkListingLine(line);
    this.entries++;
    if (this.entries > 2_000_000) throw new ArchiveError("아카이브 항목이 너무 많습니다");
    this.total += e.size;
    if (e.type === "file" && e.name === ARCHIVE_MANIFEST) {
      if (e.size > 64 * 1024) throw new ArchiveError("아카이브 매니페스트가 너무 큽니다");
      this.manifest = true;
    }
    if (e.type === "file" && e.name === "repo/config") this.config = true;
  }

  finish(): void {
    if (!this.manifest) throw new ArchiveError("Desk 백업 아카이브가 아닙니다 (매니페스트 없음)");
    if (!this.config) throw new ArchiveError("아카이브에 저장소가 없습니다");
  }
}
