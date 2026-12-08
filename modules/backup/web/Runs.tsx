import type { BackupRun } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { backupApi } from "./api.ts";
import { formatBytes, formatDate, KIND_LABEL, RunStatus, TRIGGER_LABEL } from "./common.tsx";

// 실행 기록 (T14.5): backup_runs. 내보낸 아카이브는 여기서 내려받는다

export function RunsTab({ narrow }: { narrow: boolean }) {
  const runs = useQuery({
    queryKey: ["backup", "runs"],
    queryFn: () => backupApi.runs(100),
    refetchInterval: (q) =>
      q.state.data?.items.some((r) => r.status === "running") === true ? 2000 : 15_000,
  });
  const items = runs.data?.items ?? [];
  return (
    <div className="p-3" data-testid="backup-runs">
      {narrow ? (
        // 좁은 화면 (모바일): 표 대신 카드 목록
        <ul className="flex flex-col divide-y rounded-md border">
          {items.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-1 p-3 text-sm"
              data-testid="backup-run"
              data-kind={r.kind}
            >
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">
                  {KIND_LABEL[r.kind]}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    · {TRIGGER_LABEL[r.trigger]}
                  </span>
                </span>
                <RunStatus status={r.status} progress={r.progress} />
              </div>
              <p className="text-xs text-muted-foreground">
                {formatDate(r.startedAt)} · {r.targetName ?? "-"} · {formatBytes(r.totalBytes)}
              </p>
              <RunDetail r={r} narrow />
            </li>
          ))}
        </ul>
      ) : (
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
            {items.map((r) => (
              <tr
                key={r.id}
                className="border-b align-top"
                data-testid="backup-run"
                data-kind={r.kind}
              >
                <td className="p-2 whitespace-nowrap">{formatDate(r.startedAt)}</td>
                <td className="p-2 whitespace-nowrap">
                  {KIND_LABEL[r.kind]}{" "}
                  <span className="text-xs text-muted-foreground">
                    · {TRIGGER_LABEL[r.trigger]}
                  </span>
                </td>
                <td className="p-2">{r.targetName ?? "-"}</td>
                <td className="p-2">
                  <RunStatus status={r.status} progress={r.progress} />
                </td>
                <td className="p-2 whitespace-nowrap">{formatBytes(r.totalBytes)}</td>
                <td className="p-2 text-xs break-all text-muted-foreground">
                  <RunDetail r={r} narrow={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {runs.data?.items.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">기록이 없습니다</p>
      )}
    </div>
  );
}

function RunDetail({ r, narrow }: { r: BackupRun; narrow: boolean }) {
  const download =
    r.download === null ? null : (
      <Button
        asChild
        size="sm"
        variant="outline"
        className={narrow ? "h-11 max-w-full justify-start self-start" : "mt-1 ml-1 h-7"}
      >
        <a
          href={backupApi.downloadUrl(r.id)}
          download={r.download.name}
          data-testid="backup-download"
        >
          <DownloadIcon />{" "}
          <span className={narrow ? "truncate" : undefined}>
            {r.download.name} ({formatBytes(r.download.size)})
          </span>
        </a>
      </Button>
    );
  if (!narrow)
    return (
      <>
        {r.snapshotId !== null && (
          <span className="mr-1 font-mono">{r.snapshotId.slice(0, 8)}</span>
        )}
        {r.message}
        {download}
      </>
    );
  return (
    <>
      {(r.snapshotId !== null || r.message !== null) && (
        <p className="text-xs break-all text-muted-foreground">
          {r.snapshotId !== null && (
            <span className="mr-1 font-mono">{r.snapshotId.slice(0, 8)}</span>
          )}
          {r.message}
        </p>
      )}
      {download}
    </>
  );
}
