import { cn } from "@desk/ui/lib/utils";
import {
  FileArchiveIcon,
  FileAudioIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderIcon,
  LinkIcon,
} from "lucide-react";
import { useState } from "react";
import { hasThumbnail, previewKindOf } from "../shared/kinds.ts";
import type { FileEntry } from "../shared/types.ts";
import { thumbUrl } from "./api.ts";

// 파일 종류 아이콘과 썸네일

export function FileTypeIcon({
  entry,
  className,
}: {
  entry: Pick<FileEntry, "type" | "name" | "ext"> & { broken?: boolean | undefined };
  className?: string | undefined;
}) {
  const cls = cn("shrink-0", className);
  if (entry.broken === true) return <LinkIcon className={cn(cls, "text-destructive")} />;
  if (entry.type === "dir")
    return <FolderIcon className={cn(cls, "fill-primary/25 text-primary")} />;
  if (["zip", "gz", "tar", "7z", "rar"].includes(entry.ext))
    return <FileArchiveIcon className={cn(cls, "text-amber-500")} />;
  if (["xlsx", "xls", "csv", "tsv"].includes(entry.ext))
    return <FileSpreadsheetIcon className={cn(cls, "text-emerald-500")} />;
  switch (previewKindOf(entry.name)) {
    case "image":
      return <FileImageIcon className={cn(cls, "text-sky-500")} />;
    case "video":
      return <FileVideoIcon className={cn(cls, "text-violet-500")} />;
    case "audio":
      return <FileAudioIcon className={cn(cls, "text-pink-500")} />;
    case "pdf":
      return <FileTextIcon className={cn(cls, "text-red-500")} />;
    case "markdown":
    case "text":
      return <FileTextIcon className={cn(cls, "text-muted-foreground")} />;
    case "code":
      return <FileCodeIcon className={cn(cls, "text-indigo-500")} />;
    default:
      return <FileIcon className={cn(cls, "text-muted-foreground")} />;
  }
}

/** 썸네일이 있으면 보여 주고, 실패하면 아이콘 */
export function Thumb({
  entry,
  size,
  className,
}: {
  entry: FileEntry;
  size: 128 | 256;
  className?: string | undefined;
}) {
  const [failed, setFailed] = useState(false);
  if (entry.type !== "file" || failed || !hasThumbnail(entry.name)) {
    return <FileTypeIcon entry={entry} className={className} />;
  }
  return (
    <img
      src={`${thumbUrl(entry.path, size)}&v=${entry.mtime}`}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      className="max-h-full max-w-full rounded-sm object-contain shadow-sm"
    />
  );
}
