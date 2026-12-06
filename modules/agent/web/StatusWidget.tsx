import { useHost, type WidgetProps } from "@desk/module-sdk/web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { agentApi } from "./api.ts";

// 대시보드 위젯 "에이전트 작업" (T12.19): 실행 중/승인 대기. 실시간 값은 SSE(stream)로 갱신한다

export default function StatusWidget({ visible, refreshMs, hidden, openLink }: WidgetProps) {
  const host = useHost();
  const qc = useQueryClient();
  const runs = useQuery({
    queryKey: ["agent", "widget", "runs"],
    queryFn: () => agentApi.runs(),
    refetchInterval: visible ? refreshMs : false,
  });
  useEffect(
    () =>
      host.events.subscribe("agent", "stream", (data) => {
        if (typeof data === "object" && data !== null && "kind" in data && data.kind === "status")
          void qc.invalidateQueries({ queryKey: ["agent", "widget"] });
      }),
    [host, qc],
  );
  const items = runs.data?.items ?? [];
  const running = items.filter((r) => r.status === "running" || r.status === "queued");
  const waiting = items.filter((r) => r.pendingApprovals > 0);
  return (
    <div className="flex h-full flex-col gap-1.5 text-sm">
      <div className="flex gap-4">
        <button type="button" className="text-left" onClick={() => openLink("/app/agent")}>
          <span className="block text-2xl font-semibold tabular-nums" data-testid="agent-running">
            {running.length}
          </span>
          <span className="text-xs text-muted-foreground">실행 중</span>
        </button>
        <button type="button" className="text-left" onClick={() => openLink("/app/agent")}>
          <span className="block text-2xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {waiting.reduce((n, r) => n + r.pendingApprovals, 0)}
          </span>
          <span className="text-xs text-muted-foreground">승인 대기</span>
        </button>
      </div>
      {!hidden && (
        <ul className="flex flex-col gap-0.5 overflow-hidden text-xs">
          {[...waiting, ...running].slice(0, 3).map((r) => (
            <li key={r.id}>
              <button
                type="button"
                className="w-full truncate rounded px-1 text-left hover:bg-accent"
                onClick={() => openLink(`/app/agent?run=${r.id}`)}
              >
                {r.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
