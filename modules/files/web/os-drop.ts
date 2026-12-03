// OS에서 끌어 온 파일/폴더 읽기 (T2.18). 폴더는 webkitGetAsEntry로 재귀 탐색해 상대 폴더와 함께 돌려준다.

export interface DroppedFile {
  file: File;
  /** 놓은 폴더 기준 상대 폴더 ("" 또는 "a/b") */
  relDir: string;
}

const MAX_FILES = 5000;

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

const isFileEntry = (e: FileSystemEntry): e is FileSystemFileEntry => e.isFile;
const isDirEntry = (e: FileSystemEntry): e is FileSystemDirectoryEntry => e.isDirectory;

async function walkEntry(
  entry: FileSystemEntry,
  relDir: string,
  out: DroppedFile[],
): Promise<void> {
  if (out.length >= MAX_FILES) return;
  if (isFileEntry(entry)) {
    out.push({ file: await fileOf(entry), relDir });
    return;
  }
  if (isDirEntry(entry)) {
    const reader = entry.createReader();
    const sub = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
    // 빈 폴더도 만들 수 있게 표시용 항목을 넣지 않고, 업로드 쪽에서 relDir로 폴더를 만든다
    for (;;) {
      const batch = await readEntries(reader);
      if (batch.length === 0) break;
      for (const child of batch) await walkEntry(child, sub, out);
    }
  }
}

export function hasOsFiles(dt: DataTransfer | null): boolean {
  return dt !== null && [...dt.types].includes("Files");
}

export async function readDroppedFiles(dt: DataTransfer): Promise<DroppedFile[]> {
  const out: DroppedFile[] = [];
  const entries = [...dt.items]
    .filter((i) => i.kind === "file")
    .map((i) => i.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => e !== null);
  if (entries.length === 0) {
    for (const f of dt.files) out.push({ file: f, relDir: "" });
    return out;
  }
  for (const e of entries) await walkEntry(e, "", out);
  return out;
}
