import { useDraggable, useDroppable } from "@dnd-kit/core";
import { cn } from "@desk/ui/lib/utils";
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import type { FileEntry } from "../shared/types.ts";
import { useFiles } from "./context.tsx";

// 목록/아이콘/컬럼 보기가 함께 쓰는 항목 동작: 선택, 열기, 드래그(dnd-kit), 폴더에 놓기

export const DRAG_PREFIX = "item:";
export const DROP_PREFIX = "drop:";

export function useItem(entry: FileEntry, opts: { onClick?: (e: React.MouseEvent) => void } = {}) {
  const files = useFiles();
  const drag = useDraggable({ id: `${DRAG_PREFIX}${entry.path}`, data: { path: entry.path } });
  const drop = useDroppable({
    id: `${DROP_PREFIX}${entry.path}`,
    data: { path: entry.path },
    disabled: entry.type !== "dir" || entry.broken === true,
  });
  const selected = files.selection.selected.has(entry.path);
  const setRef = (el: HTMLElement | null) => {
    drag.setNodeRef(el);
    drop.setNodeRef(el);
  };
  const props: HTMLAttributes<HTMLElement> & { "data-path": string; "data-selected": boolean } = {
    "data-path": entry.path,
    "data-selected": selected,
    ...drag.attributes,
    ...drag.listeners,
    tabIndex: -1,
    role: "option",
    "aria-selected": selected,
    onClick: (e) => {
      e.stopPropagation();
      if (opts.onClick !== undefined) opts.onClick(e);
      // 좁은 화면(터치)에서는 한 번 누르면 연다 (선택은 길게 눌러 메뉴로)
      else if (files.touch && !e.shiftKey && !e.ctrlKey && !e.metaKey) files.open(entry);
      else files.select(entry.path, { shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey });
    },
    onDoubleClick: (e) => {
      e.stopPropagation();
      files.open(entry);
    },
  };
  return {
    setRef,
    props,
    selected,
    isDragging: drag.isDragging,
    isOver: drop.isOver || files.dropTarget === entry.path,
  };
}

export function RenameInput({ entry, className }: { entry: FileEntry; className?: string }) {
  const files = useFiles();
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(entry.name);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    el.focus();
    // 확장자 앞까지만 선택
    const dot = entry.type === "dir" ? -1 : entry.name.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
  }, [entry]);
  const commit = () => {
    if (value.trim() === "" || value === entry.name) files.cancelRename();
    else void files.commitRename(entry.path, value);
  };
  return (
    <input
      ref={ref}
      value={value}
      aria-label="새 이름"
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") files.cancelRename();
      }}
      onBlur={commit}
      className={cn(
        "w-full min-w-0 rounded-sm border border-primary bg-background px-1 text-sm outline-none",
        className,
      )}
    />
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}
