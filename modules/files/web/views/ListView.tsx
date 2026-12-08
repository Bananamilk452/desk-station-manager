import { cn } from "@desk/ui/lib/utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useRef } from "react";
import { formatBytes } from "../../shared/kinds.ts";
import type { FileEntry } from "../../shared/types.ts";
import { useFiles } from "../context.tsx";
import { FileTypeIcon } from "../icons.tsx";
import { EmptyState, RenameInput, useItem } from "../items.tsx";
import { useMarquee } from "../marquee.tsx";
import type { SortKey } from "../selection.ts";

// 목록 보기 (T2.15): 가상화된 행, 열 머리글로 정렬

const ROW = 30;
/** 좁은 화면(터치): 이름 + 아랫줄(날짜 · 크기)로 크게 (T13.6) */
const TOUCH_ROW = 56;
const dateFmt = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

export function formatDate(ms: number): string {
  return dateFmt.format(new Date(ms));
}

export function kindLabel(e: FileEntry): string {
  if (e.type === "dir") return "폴더";
  if (e.broken === true) return "깨진 링크";
  return e.ext === "" ? "파일" : `${e.ext.toUpperCase()} 파일`;
}

const COLUMNS: Array<{ key: SortKey; label: string; className: string }> = [
  { key: "name", label: "이름", className: "flex-1 min-w-0" },
  { key: "mtime", label: "수정한 날짜", className: "w-44 shrink-0" },
  { key: "type", label: "종류", className: "w-28 shrink-0" },
  { key: "size", label: "크기", className: "w-24 shrink-0 text-right" },
];

export function ListView() {
  const files = useFiles();
  const scrollRef = useRef<HTMLDivElement>(null);
  const marquee = useMarquee(scrollRef);
  // React Compiler를 쓰지 않으므로 useVirtualizer의 메모이제이션 경고는 해당 없다
  // oxlint-disable-next-line react/incompatible-library
  const virt = useVirtualizer({
    count: files.entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (files.touch ? TOUCH_ROW : ROW),
    overscan: 12,
  });
  const { key, dir } = files.sort;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="files-list-view">
      <div
        className={cn(
          "flex h-8 shrink-0 items-center border-b bg-muted/40 px-3 text-xs font-medium text-muted-foreground select-none",
          files.touch && "hidden",
        )}
      >
        {COLUMNS.map((c) => (
          <button
            key={c.key}
            type="button"
            className={cn(
              "flex items-center gap-1 px-1 hover:text-foreground",
              c.className,
              c.key === "size" && "justify-end",
            )}
            onClick={() =>
              files.setSort({ key: c.key, dir: key === c.key && dir === "asc" ? "desc" : "asc" })
            }
          >
            {c.label}
            {key === c.key &&
              (dir === "asc" ? (
                <ArrowUpIcon className="size-3" />
              ) : (
                <ArrowDownIcon className="size-3" />
              ))}
          </button>
        ))}
      </div>
      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-auto"
        onPointerDown={files.touch ? undefined : marquee.onPointerDown}
        role="listbox"
        aria-multiselectable
        aria-label="파일 목록"
      >
        <div style={{ height: virt.getTotalSize() }} className="relative min-h-full">
          {virt.getVirtualItems().map((row) => {
            const entry = files.entries[row.index];
            if (entry === undefined) return null;
            return (
              <Row key={entry.path} entry={entry} top={row.start} even={row.index % 2 === 0} />
            );
          })}
        </div>
        {files.entries.length === 0 && !files.loading && (
          <EmptyState>{files.error ?? "비어 있는 폴더입니다"}</EmptyState>
        )}
      </div>
      {marquee.overlay}
    </div>
  );
}

function Row({ entry, top, even }: { entry: FileEntry; top: number; even: boolean }) {
  const files = useFiles();
  const item = useItem(entry);
  if (files.touch)
    return (
      <div
        ref={item.setRef}
        {...item.props}
        className={cn(
          "absolute right-0 left-0 flex items-center gap-3 border-b px-4 outline-none active:bg-accent",
          item.selected && "bg-primary/15",
          entry.hidden && "opacity-70",
        )}
        style={{ top, height: TOUCH_ROW }}
        data-testid="file-row"
      >
        <FileTypeIcon entry={entry} className="size-6 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col">
          {files.renaming === entry.path ? (
            <RenameInput entry={entry} />
          ) : (
            <span className="truncate text-sm">{entry.name}</span>
          )}
          <span className="truncate text-xs text-muted-foreground tabular-nums">
            {formatDate(entry.mtime)}
            {entry.type === "dir" ? "" : ` · ${formatBytes(entry.size)}`}
          </span>
        </div>
      </div>
    );
  return (
    <div
      ref={item.setRef}
      {...item.props}
      className={cn(
        "absolute right-0 left-0 flex h-[30px] cursor-default items-center px-3 text-sm outline-none",
        even && "bg-muted/25",
        item.selected && "bg-primary/15 text-foreground",
        item.isOver && "bg-primary/25 ring-1 ring-primary ring-inset",
        item.isDragging && "opacity-50",
        entry.hidden && "opacity-70",
      )}
      style={{ top }}
      data-testid="file-row"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
        <FileTypeIcon entry={entry} className="size-4" />
        {files.renaming === entry.path ? (
          <RenameInput entry={entry} />
        ) : (
          <span className="truncate">{entry.name}</span>
        )}
      </div>
      <div className="w-44 shrink-0 px-1 text-xs text-muted-foreground tabular-nums">
        {formatDate(entry.mtime)}
      </div>
      <div className="w-28 shrink-0 truncate px-1 text-xs text-muted-foreground">
        {kindLabel(entry)}
      </div>
      <div className="w-24 shrink-0 px-1 text-right text-xs text-muted-foreground tabular-nums">
        {entry.type === "dir" ? "—" : formatBytes(entry.size)}
      </div>
    </div>
  );
}
