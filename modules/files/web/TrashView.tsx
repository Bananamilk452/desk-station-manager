import { Button } from "@desk/ui/components/button";
import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { formatBytes } from "../shared/kinds.ts";
import { extName } from "../shared/paths.ts";
import { filesApi } from "./api.ts";
import { FileTypeIcon } from "./icons.tsx";
import { formatDate } from "./views/ListView.tsx";

// 휴지통 (T2.7): 복원, 영구 삭제, 비우기 (되돌릴 수 없는 동작은 확인을 받는다). 목록은 가상화 (T9.2)

export const TRASH_KEY = ["files", "trash"] as const;
const ROW = 36;

export function TrashView({
  confirm,
  onError,
}: {
  confirm: (title: string, body: ReactNode, action: string) => Promise<boolean>;
  onError: (err: unknown) => void;
}) {
  const trash = useQuery({ queryKey: TRASH_KEY, queryFn: filesApi.trashList });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const items = trash.data?.items ?? [];
  const ids = [...selected].filter((id) => items.some((i) => i.id === id));
  const scrollRef = useRef<HTMLDivElement>(null);
  // React Compiler를 쓰지 않으므로 useVirtualizer의 메모이제이션 경고는 해당 없다
  // oxlint-disable-next-line react/incompatible-library
  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 12,
  });

  const restore = () => void filesApi.restore(ids).catch(onError);
  const remove = async () => {
    if (
      !(await confirm(
        "영구 삭제",
        `선택한 ${ids.length}개 항목을 영구 삭제합니다. 되돌릴 수 없습니다.`,
        "영구 삭제",
      ))
    )
      return;
    await filesApi.deleteForever(ids).catch(onError);
  };
  const empty = async () => {
    if (
      !(await confirm(
        "휴지통 비우기",
        `휴지통의 ${items.length}개 항목을 모두 영구 삭제합니다. 되돌릴 수 없습니다.`,
        "비우기",
      ))
    )
      return;
    await filesApi.emptyTrash().catch(onError);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="trash-view">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm">
        <Button size="sm" variant="outline" disabled={ids.length === 0} onClick={restore}>
          <RotateCcwIcon /> 복원
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={ids.length === 0}
          onClick={() => void remove()}
        >
          <Trash2Icon /> 영구 삭제
        </Button>
        <div className="flex-1" />
        <span className="text-xs text-muted-foreground">항목 {items.length}개</span>
        <Button
          size="sm"
          variant="destructive"
          disabled={items.length === 0}
          onClick={() => void empty()}
        >
          휴지통 비우기
        </Button>
      </div>
      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-auto"
        role="listbox"
        aria-label="휴지통"
        aria-multiselectable
      >
        {items.length === 0 && !trash.isPending && (
          <p className="p-8 text-center text-sm text-muted-foreground">휴지통이 비어 있습니다</p>
        )}
        <div className="relative" style={{ height: virt.getTotalSize() }}>
          {virt.getVirtualItems().map((row) => {
            const it = items[row.index];
            if (it === undefined) return null;
            const sel = selected.has(it.id);
            return (
              <div
                key={it.id}
                role="option"
                aria-selected={sel}
                tabIndex={-1}
                data-testid="trash-row"
                onClick={(e) => {
                  const next = new Set(e.ctrlKey || e.metaKey ? selected : []);
                  if (sel && (e.ctrlKey || e.metaKey)) next.delete(it.id);
                  else next.add(it.id);
                  setSelected(next);
                }}
                className={cn(
                  "absolute right-0 left-0 flex h-9 cursor-default items-center gap-3 border-b px-3 text-sm",
                  sel && "bg-primary/15",
                )}
                style={{ top: row.start }}
              >
                <FileTypeIcon
                  entry={{ type: it.type, name: it.name, ext: extName(it.name) }}
                  className="size-4"
                />
                <span className="min-w-0 flex-1 truncate">{it.name}</span>
                <span
                  className="w-64 truncate font-mono text-xs text-muted-foreground"
                  title={it.originalPath}
                >
                  {it.originalPath}
                </span>
                <span className="w-36 text-xs text-muted-foreground tabular-nums">
                  {formatDate(it.deletedAt)}
                </span>
                <span className="w-20 text-right text-xs text-muted-foreground tabular-nums">
                  {formatBytes(it.size)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
