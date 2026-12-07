import { Button } from "@desk/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { backupApi } from "./api.ts";
import { formatBytes, formatDate, KIND_LABEL, RunStatus, TRIGGER_LABEL } from "./common.tsx";

// 실행 기록 (T14.5): backup_runs. 내보낸 아카이브는 여기서 내려받는다

export function RunsTab() {
  const runs = useQuery({
    queryKey: ["backup", "runs"],
    queryFn: () => backupApi.runs(100),
    refetchInterval: (q) =>
      q.state.data?.items.some((r) => r.status === "running") === true ? 2000 : 15_000,
  });
  return (
    <div className="p-3" data-testid="backup-runs">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b">
            <th className="p-2 font-normal">시작</th>
            <th className="p-2 font-normal">작업</th>
            <th className="p-2 font-normal">저장소</th>
            <th className="p-2 font-normal">상태</th>
            <th className="p-2 font-normal">크기</th>
            <th className="p-2 font-normal">내용</th>
          </tr>
        </thead>
        <tbody>
          {(runs.data?.items ?? []).map((r) => (
            <tr
              key={r.id}
              className="border-b align-top"
              data-testid="backup-run"
              data-kind={r.kind}
            >
              <td className="p-2 whitespace-nowrap">{formatDate(r.startedAt)}</td>
              <td className="p-2 whitespace-nowrap">
                {KIND_LABEL[r.kind]}{" "}
                <span className="text-xs text-muted-foreground">· {TRIGGER_LABEL[r.trigger]}</span>
              </td>
              <td className="p-2">{r.targetName ?? "-"}</td>
              <td className="p-2">
                <RunStatus status={r.status} progress={r.progress} />
              </td>
              <td className="p-2 whitespace-nowrap">{formatBytes(r.totalBytes)}</td>
              <td className="p-2 text-xs break-all text-muted-foreground">
                {r.snapshotId !== null && (
                  <span className="mr-1 font-mono">{r.snapshotId.slice(0, 8)}</span>
                )}
                {r.message}
                {r.download !== null && (
                  <Button asChild size="sm" variant="outline" className="mt-1 ml-1 h-7">
                    <a
                      href={backupApi.downloadUrl(r.id)}
                      download={r.download.name}
                      data-testid="backup-download"
                    >
                      <DownloadIcon /> {r.download.name} ({formatBytes(r.download.size)})
                    </a>
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {runs.data?.items.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">기록이 없습니다</p>
      )}
    </div>
  );
}
