import type { WidgetProps } from "@desk/module-sdk/web";
import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { tasksApi } from "./api.ts";

// 대시보드 위젯 "오늘 할 일" (T12.19): 지난 마감 + 오늘

export default function TodayWidget({ visible, refreshMs, hidden, openLink }: WidgetProps) {
  const q = useQuery({
    queryKey: ["tasks", "widget", "today"],
    queryFn: () => tasksApi.list({ view: "today", limit: 30 }),
    refetchInterval: visible ? refreshMs : false,
  });
  const items = q.data?.items ?? [];
  const today = q.data?.today ?? "";
  if (q.isError) return <p className="text-sm text-destructive">할 일을 불러오지 못했습니다</p>;
  if (items.length === 0)
    return <p className="text-sm text-muted-foreground">오늘 할 일이 없습니다</p>;
  const overdue = items.filter((t) => t.dueDate !== null && t.dueDate < today).length;
  return (
    <div className="flex h-full flex-col gap-1 text-sm">
      <p className="text-xs text-muted-foreground">
        {items.length}개{overdue > 0 && <span className="text-destructive"> · 지남 {overdue}</span>}
      </p>
      <ul className="flex flex-col gap-0.5 overflow-hidden">
        {items.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-accent"
              onClick={() => openLink(`/app/tasks?task=${t.id}`)}
            >
              <span
                className={cn(
                  "size-3 shrink-0 rounded-full border",
                  t.dueDate !== null && t.dueDate < today
                    ? "border-destructive"
                    : "border-muted-foreground",
                )}
              />
              <span className="truncate">{hidden ? "할 일" : t.title}</span>
              {t.dueTime !== null && (
                <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                  {t.dueTime}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
