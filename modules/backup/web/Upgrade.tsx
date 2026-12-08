import { useHost } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Switch } from "@desk/ui/components/switch";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { backupApi } from "./api.ts";
import { errorMessage, formatDate } from "./common.tsx";

// 업그레이드 (T14.14, T14.15, ADR 055): 지금 버전, 새 버전 확인(선택, 기본 꺼짐), 릴리스 노트, 호스트 스크립트 안내, 기록.
// 업그레이드 자체는 호스트에서 `scripts/upgrade.sh`로 한다 (컨테이너에 Docker 쓰기 권한을 주지 않는다).

export function UpgradeTab({ narrow }: { narrow: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["backup", "update"], queryFn: backupApi.update });
  const settings = useQuery({ queryKey: ["backup", "settings"], queryFn: backupApi.settings });
  const check = useMutation({
    mutationFn: backupApi.checkUpdate,
    onSuccess: (d) => qc.setQueryData(["backup", "update"], d),
    onError: (err) =>
      host.toast({ title: "확인하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const toggle = useMutation({
    mutationFn: (on: boolean) =>
      backupApi.saveSettings({ ...settings.data?.values, updateCheck: on }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["backup"] }),
    onError: (err) =>
      host.toast({ title: "바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const d = info.data;
  if (d === undefined) return <p className="p-4 text-sm text-muted-foreground">불러오는 중…</p>;
  const target = d.latest?.version ?? "<새 버전>";

  return (
    <div
      className={cn("flex flex-col gap-4 text-sm", narrow ? "p-3" : "p-4")}
      data-testid="backup-upgrade"
    >
      <Card>
        <CardHeader
          className={cn("flex flex-row items-center justify-between", narrow && "flex-wrap gap-2")}
        >
          <CardTitle className="flex flex-wrap items-center gap-2">
            버전 {d.current}
            {d.updateAvailable && (
              <Badge data-testid="update-available">새 버전 {d.latest?.version}</Badge>
            )}
          </CardTitle>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2">
              <Switch
                checked={d.enabled}
                onCheckedChange={(c) => toggle.mutate(c)}
                data-testid="update-check-switch"
              />{" "}
              새 버전 확인
            </label>
            <Button
              size="sm"
              variant="outline"
              onClick={() => check.mutate()}
              disabled={check.isPending}
            >
              <RefreshCwIcon /> 지금 확인
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            켜면 하루 한 번 GitHub 릴리스를 조회합니다 (기본 꺼짐). 마지막 확인{" "}
            {formatDate(d.checkedAt)}
            {d.error !== null && ` · ${d.error}`}
          </p>
          {d.latest !== null && (
            <div className="rounded-md border p-3">
              <p className="font-medium">
                {d.latest.name}{" "}
                <a
                  className="text-xs text-primary underline"
                  href={d.latest.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  릴리스 페이지
                </a>
              </p>
              <p className="text-xs text-muted-foreground">{formatDate(d.latest.publishedAt)}</p>
              {/* 릴리스 노트는 HTML로 그리지 않고 텍스트 그대로 보여 준다 */}
              <pre
                className="mt-2 max-h-72 overflow-auto text-xs whitespace-pre-wrap"
                data-testid="release-notes"
              >
                {d.latest.notes || "(릴리스 노트 없음)"}
              </pre>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>업그레이드 방법</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p>
            서버(호스트)의 레포 폴더에서 실행합니다. 전체 백업 → 지금 이미지 기록 → 새 이미지 →
            재시작 → 헬스 체크 순서로 진행하고, 실패하면 이전 이미지와 마이그레이션 전 DB 덤프로
            되돌립니다.
          </p>
          <pre
            className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs"
            data-testid="upgrade-command"
          >
            {`./scripts/upgrade.sh ${target}`}
          </pre>
          <p className="text-xs text-muted-foreground">
            결과는 알림(업그레이드)과 감사 로그에 남습니다. 자세한 내용은 docs/install.md의
            &quot;업그레이드&quot;.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>기록</CardTitle>
        </CardHeader>
        <CardContent>
          {d.history.length === 0 ? (
            <p className="text-muted-foreground">업그레이드 기록이 없습니다</p>
          ) : (
            <ul className="flex flex-col gap-1" data-testid="upgrade-history">
              {d.history.map((h, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <Badge variant={h.success ? "secondary" : "destructive"}>
                    {h.success ? "성공" : "롤백"}
                  </Badge>
                  {h.from ?? "?"} → {h.to ?? "?"}
                  <span className="text-xs text-muted-foreground">{formatDate(h.at)}</span>
                  {h.message !== null && (
                    <span className="text-xs text-muted-foreground">{h.message}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
