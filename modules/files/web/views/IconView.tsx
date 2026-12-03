import { cn } from "@desk/ui/lib/utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState } from "react";
import type { FileEntry } from "../../shared/types.ts";
import { useFiles } from "../context.tsx";
import { Thumb } from "../icons.tsx";
import { EmptyState, RenameInput, useItem } from "../items.tsx";
import { useMarquee } from "../marquee.tsx";

// 아이콘 보기 (T2.15): 썸네일 격자, 행 단위 가상화

const CELL_W = 112;
const CELL_H = 118;

export function IconView() {
  const files = useFiles();
  const scrollRef = useRef<HTMLDivElement>(null);
  const marquee = useMarquee(scrollRef);
  const [cols, setCols] = useState(6);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el === null) return undefined;
    const ro = new ResizeObserver(() =>
      setCols(Math.max(1, Math.floor((el.clientWidth - 16) / CELL_W))),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rows = Math.ceil(files.entries.length / cols);
  // React Compiler를 쓰지 않으므로 useVirtualizer의 메모이제이션 경고는 해당 없다
  // oxlint-disable-next-line react/incompatible-library
  const virt = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CELL_H,
    overscan: 4,
  });

  return (
    <div
      ref={scrollRef}
      className="relative h-full min-h-0 overflow-auto p-2"
      onPointerDown={marquee.onPointerDown}
      role="listbox"
      aria-multiselectable
      aria-label="파일 목록"
      data-testid="files-icon-view"
    >
      <div style={{ height: virt.getTotalSize() }} className="relative min-h-full">
        {virt.getVirtualItems().map((row) => (
          <div
            key={row.index}
            className="absolute right-0 left-0 flex"
            style={{ top: row.start, height: CELL_H }}
          >
            {files.entries.slice(row.index * cols, row.index * cols + cols).map((e) => (
              <Cell key={e.path} entry={e} />
            ))}
          </div>
        ))}
      </div>
      {files.entries.length === 0 && !files.loading && (
        <EmptyState>{files.error ?? "비어 있는 폴더입니다"}</EmptyState>
      )}
      {marquee.overlay}
    </div>
  );
}

function Cell({ entry }: { entry: FileEntry }) {
  const files = useFiles();
  const item = useItem(entry);
  return (
    <div
      ref={item.setRef}
      {...item.props}
      className={cn(
        "m-1 flex w-[104px] cursor-default flex-col items-center gap-1 rounded-lg p-1.5 text-center outline-none",
        item.selected && "bg-primary/15",
        item.isOver && "bg-primary/25 ring-1 ring-primary",
        item.isDragging && "opacity-50",
        entry.hidden && "opacity-70",
      )}
      data-testid="file-cell"
    >
      <div className="flex size-16 items-center justify-center">
        <Thumb entry={entry} size={128} className="size-14" />
      </div>
      {files.renaming === entry.path ? (
        <RenameInput entry={entry} className="text-center text-xs" />
      ) : (
        <span
          className={cn("line-clamp-2 w-full text-xs break-all", item.selected && "font-medium")}
        >
          {entry.name}
        </span>
      )}
    </div>
  );
}
