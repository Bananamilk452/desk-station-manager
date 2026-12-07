import type { WidgetProps } from "@desk/module-sdk/web";
import { useHost } from "@desk/module-sdk/web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { automationApi } from "./api.ts";
import { StatusBadge } from "./common.tsx";

// 대시보드 위젯 "자동화 최근 실행" (T12.19)

export default function RecentWidget({ visible, refreshMs, hidden, openLink }: WidgetProps) {
  const host = useHost();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["automation", "runs", "widget"],
    queryFn: () => automationApi.runs({ limit: 6 }),
    refetchInterval: visible ? refreshMs : false,
  });
  useEffect(
    () =>
      host.events.subscribe("automation", "run", () => {
        void qc.invalidateQueries({ queryKey: ["automation", "runs", "widget"] });
      }),
    [host, qc],
  );
  const items = q.data?.items ?? [];
  const waiting = items.filter((r) => r.status === "waiting_approval").length;
  if (items.length === 0)
    return <p className="text-sm text-muted-foreground">실행 기록이 없습니다</p>;
  return (
    <div className="flex h-full flex-col gap-1 text-sm">
      {waiting > 0 && (
        <button
          type="button"
          className="rounded bg-amber-500/15 px-2 py-1 text-left text-xs text-amber-700 dark:text-amber-300"
          onClick={() => openLink("/app/automation?tab=runs")}
        >
          승인 대기 {waiting}건
        </button>
      )}
      <ul className="flex flex-col gap-1 overflow-hidden">
        {items.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => openLink(`/app/automation?run=${r.id}`)}
              className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-accent"
            >
              <StatusBadge status={r.status} />
              <span className="truncate">{hidden ? "자동화 실행" : r.ruleName}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {new Date(r.createdAt).toLocaleTimeString("ko-KR", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
