import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { formatBytes } from "../../shared/kinds.ts";
import { parentPath } from "../../shared/paths.ts";
import type { FileEntry } from "../../shared/types.ts";
import { filesApi } from "../api.ts";
import { useFiles } from "../context.tsx";
import { FileTypeIcon } from "../icons.tsx";
import { RenameInput, useItem } from "../items.tsx";
import { Preview } from "../Preview.tsx";
import { sortEntries } from "../selection.ts";
import { formatDate, kindLabel } from "./ListView.tsx";

// 컬럼 보기 (T2.15, Finder 스타일): 루트부터 현재 폴더까지 한 열씩, 파일을 고르면 오른쪽에 미리보기
// 열마다 가상화한다 (T9.2)

const ROW = 28;

export function ancestorsOf(path: string): string[] {
  const out = ["/"];
  let acc = "";
  for (const seg of path.split("/").filter(Boolean)) {
    acc += `/${seg}`;
    out.push(acc);
  }
  return out;
}

export function ColumnView() {
  const files = useFiles();
  const chain = ancestorsOf(files.cwd);
  const scrollRef = useRef<HTMLDivElement>(null);
  const selected = files.selectedEntries();
  const previewEntry =
    selected.length === 1 && selected[0]?.type !== "dir" ? selected[0] : undefined;

  // 새 열이 생기면 오른쪽 끝으로 스크롤
  const scrollKey = `${files.cwd}\u0000${previewEntry?.path ?? ""}`;
  const lastKey = useRef("");
  useEffect(() => {
    if (lastKey.current === scrollKey) return;
    lastKey.current = scrollKey;
    const el = scrollRef.current;
    if (el !== null) el.scrollTo({ left: el.scrollWidth, behavior: "smooth" });
  });

  return (
    <div
      ref={scrollRef}
      className="flex h-full min-h-0 overflow-x-auto"
      data-testid="files-column-view"
    >
      {chain.map((dir, i) => (
        <Column
          key={dir}
          dir={dir}
          activeChild={chain[i + 1] ?? null}
          isCurrent={i === chain.length - 1}
        />
      ))}
      {previewEntry !== undefined && (
        <div className="flex w-80 shrink-0 flex-col border-r" data-testid="column-preview">
          <div className="min-h-0 flex-1">
            <Preview entry={previewEntry} compact />
          </div>
          <dl className="grid shrink-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t p-3 text-xs">
            <dt className="text-muted-foreground">이름</dt>
            <dd className="truncate font-medium">{previewEntry.name}</dd>
            <dt className="text-muted-foreground">종류</dt>
            <dd>{kindLabel(previewEntry)}</dd>
            <dt className="text-muted-foreground">크기</dt>
            <dd>{formatBytes(previewEntry.size)}</dd>
            <dt className="text-muted-foreground">수정</dt>
            <dd>{formatDate(previewEntry.mtime)}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}

function Column({
  dir,
  activeChild,
  isCurrent,
}: {
  dir: string;
  activeChild: string | null;
  isCurrent: boolean;
}) {
  const files = useFiles();
  const list = useQuery({
    queryKey: ["files", "list", dir, files.showHidden],
    queryFn: ({ signal }) => filesApi.list(dir, { hidden: files.showHidden }, signal),
    enabled: !isCurrent,
  });
  const entries = isCurrent
    ? files.entries
    : sortEntries(list.data?.entries ?? [], files.sort.key, files.sort.dir);
  const scrollRef = useRef<HTMLDivElement>(null);
  // React Compiler를 쓰지 않으므로 useVirtualizer의 메모이제이션 경고는 해당 없다
  // oxlint-disable-next-line react/incompatible-library
  const virt = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 12,
    paddingStart: 4,
    paddingEnd: 4,
  });
  // 다음 열로 이어지는 폴더가 보이도록 스크롤
  const activeIndex = activeChild === null ? -1 : entries.findIndex((e) => e.path === activeChild);
  useEffect(() => {
    if (activeIndex >= 0) virt.scrollToIndex(activeIndex, { align: "auto" });
  }, [activeIndex, virt]);
  return (
    <div
      ref={scrollRef}
      className="relative flex w-60 shrink-0 flex-col overflow-y-auto border-r"
      role="listbox"
      aria-label={dir === "/" ? "파일" : dir}
      data-column={dir}
      onClick={() => {
        if (!isCurrent) files.navigate(dir);
        else files.setSelection({ selected: new Set(), anchor: null });
      }}
    >
      <div className="relative shrink-0" style={{ height: virt.getTotalSize() }}>
        {virt.getVirtualItems().map((row) => {
          const e = entries[row.index];
          if (e === undefined) return null;
          return (
            <ColumnItem key={e.path} entry={e} active={e.path === activeChild} top={row.start} />
          );
        })}
      </div>
      {entries.length === 0 && !list.isPending && (
        <p className="p-3 text-xs text-muted-foreground">비어 있음</p>
      )}
    </div>
  );
}

function ColumnItem({ entry, active, top }: { entry: FileEntry; active: boolean; top: number }) {
  const files = useFiles();
  const item = useItem(entry, {
    onClick: (e) => {
      if (entry.type === "dir" && !(e.ctrlKey || e.metaKey || e.shiftKey)) {
        files.navigate(entry.path);
        return;
      }
      if (parentPath(entry.path) !== files.cwd) files.navigate(parentPath(entry.path));
      files.select(entry.path, { shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey });
    },
  });
  return (
    <div
      ref={item.setRef}
      {...item.props}
      className={cn(
        "absolute right-1 left-1 flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-sm outline-none",
        active && "bg-muted font-medium",
        item.selected && "bg-primary/20",
        item.isOver && "bg-primary/25 ring-1 ring-primary",
        item.isDragging && "opacity-50",
      )}
      style={{ top }}
      data-testid="column-item"
    >
      <FileTypeIcon entry={entry} className="size-4" />
      {files.renaming === entry.path ? (
        <RenameInput entry={entry} />
      ) : (
        <span className="flex-1 truncate">{entry.name}</span>
      )}
      {entry.type === "dir" && (
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
    </div>
  );
}
