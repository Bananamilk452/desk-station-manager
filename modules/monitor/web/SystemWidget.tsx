import type { WidgetProps } from "@desk/module-sdk/web";
import { Progress } from "@desk/ui/components/progress";
import { pct, useOverview } from "./widgets.tsx";

// 대시보드 위젯 "시스템 자원" (T12.19)

export default function SystemWidget({ visible, refreshMs }: WidgetProps) {
  const q = useOverview(visible, refreshMs);
  const o = q.data;
  if (q.isError) return <p className="text-sm text-destructive">불러오지 못했습니다</p>;
  if (o === undefined) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  const mem = pct(
    o.host.memTotal === null || o.host.memAvailable === null
      ? null
      : o.host.memTotal - o.host.memAvailable,
    o.host.memTotal,
  );
  const files = o.disks.find((d) => d.label === "파일") ?? o.disks[0];
  const disk = files === undefined ? null : pct(files.total - files.free, files.total);
  const rows: Array<[string, number | null]> = [
    ["CPU", o.host.cpuPercent === null ? null : Math.round(o.host.cpuPercent)],
    ["메모리", mem],
    [`디스크${files === undefined ? "" : ` (${files.label})`}`, disk],
  ];
  return (
    <div className="flex h-full flex-col justify-center gap-1.5 text-xs">
      {rows.map(([label, v]) => (
        <div key={label} className="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2">
          <span className="text-muted-foreground">{label}</span>
          <Progress value={v ?? 0} />
          <span className="text-right tabular-nums">{v === null ? "-" : `${v}%`}</span>
        </div>
      ))}
      <p className="text-muted-foreground">
        컨테이너 {o.docker.running ?? "-"}/{o.docker.total ?? "-"} 실행 중
      </p>
    </div>
  );
}
