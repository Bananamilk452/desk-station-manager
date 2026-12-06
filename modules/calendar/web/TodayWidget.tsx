import type { WidgetProps } from "@desk/module-sdk/web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { calendarApi, localDate } from "./api.ts";

// 대시보드 위젯 "오늘 일정" (T12.19)

export default function TodayWidget({ visible, refreshMs, hidden, openLink }: WidgetProps) {
  const [{ start, end }] = useState(() => {
    const s = new Date();
    s.setHours(0, 0, 0, 0);
    return { start: s, end: new Date(s.getTime() + 86_400_000) };
  });
  const q = useQuery({
    queryKey: ["calendar", "widget", localDate(start)],
    queryFn: () => calendarApi.events(start.toISOString(), end.toISOString()),
    refetchInterval: visible ? refreshMs : false,
  });
  const items = (q.data?.items ?? []).toSorted((a, b) =>
    a.allDay === b.allDay ? a.wallStart.localeCompare(b.wallStart) : a.allDay ? -1 : 1,
  );
  if (q.isError) return <p className="text-sm text-destructive">일정을 불러오지 못했습니다</p>;
  if (items.length === 0)
    return <p className="text-sm text-muted-foreground">오늘 일정이 없습니다</p>;
  return (
    <div className="flex h-full flex-col gap-1 text-sm">
      <p className="text-xs text-muted-foreground">{items.length}개</p>
      <ul className="flex flex-col gap-0.5 overflow-hidden">
        {items.map((e) => (
          <li key={e.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-accent"
              onClick={() =>
                openLink(
                  `/app/calendar?date=${e.wallStart.slice(0, 10)}&event=${encodeURIComponent(e.id)}`,
                )
              }
            >
              <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">
                {e.allDay ? "종일" : e.wallStart.slice(11, 16)}
              </span>
              <span className="truncate">{hidden ? "일정" : e.title || "(제목 없음)"}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
