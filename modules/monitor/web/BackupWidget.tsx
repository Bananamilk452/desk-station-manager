import type { WidgetProps } from "@desk/module-sdk/web";
import { useOverview } from "./widgets.tsx";

// 대시보드 위젯 "백업 상태" (T12.19). 14단계 백업 전에는 "미구성" (ADR 039의 status/lastRunAt/message 형식)

const LABEL = { none: "미구성", ok: "정상", failed: "실패", running: "백업 중" } as const;

export default function BackupWidget({ visible, refreshMs }: WidgetProps) {
  const q = useOverview(visible, refreshMs);
  const b = q.data?.backup;
  if (b === undefined) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  return (
    <div className="flex h-full flex-col justify-center gap-1 text-sm" data-testid="backup-widget">
      <p
        className={
          b.status === "failed"
            ? "text-lg font-semibold text-destructive"
            : b.status === "ok"
              ? "text-lg font-semibold text-emerald-600 dark:text-emerald-400"
              : "text-lg font-semibold text-muted-foreground"
        }
      >
        {LABEL[b.status]}
      </p>
      <p className="text-xs text-muted-foreground">
        {b.lastRunAt === null
          ? b.message
          : `${new Date(b.lastRunAt).toLocaleString("ko-KR")} · ${b.message}`}
      </p>
    </div>
  );
}
