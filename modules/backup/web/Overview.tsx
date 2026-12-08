import { useHost } from "@desk/module-sdk/web";
import type { BackupStatus } from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Checkbox } from "@desk/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Progress } from "@desk/ui/components/progress";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { KeyRoundIcon, PlayIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { backupApi } from "./api.ts";
import {
  errorMessage,
  formatBytes,
  formatDate,
  KIND_LABEL,
  RunStatus,
  SOURCE_LABEL,
} from "./common.tsx";

export function Overview({
  status,
  onTab,
  narrow,
}: {
  status: BackupStatus | null;
  onTab: (t: "targets" | "snapshots" | "runs") => void;
  narrow: boolean;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [pwOpen, setPwOpen] = useState(false);
  const run = useMutation({
    mutationFn: () => backupApi.run(),
    onSuccess: () => {
      host.toast({ title: "백업을 시작했습니다", severity: "info" });
      void qc.invalidateQueries({ queryKey: ["backup"] });
    },
    onError: (err) =>
      host.toast({
        title: "백업을 시작하지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      }),
  });

  if (status === null) return <p className="p-4 text-sm text-muted-foreground">불러오는 중…</p>;
  const r = status.running;
  const last = status.lastBackup;

  return (
    <div
      className={cn("flex flex-col gap-4", narrow ? "p-3" : "p-4")}
      data-testid="backup-overview"
    >
      {!status.serviceAvailable && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>backup 서비스에 연결할 수 없습니다</AlertTitle>
          <AlertDescription>
            {status.serviceMessage ?? "docker compose의 backup 컨테이너를 확인하세요"}
          </AlertDescription>
        </Alert>
      )}
      {!status.masterKeyInBackup && (
        <Alert>
          <KeyRoundIcon />
          <AlertTitle>마스터 키는 백업에 들어가지 않습니다</AlertTitle>
          <AlertDescription>
            마스터 키를 MASTER_KEY 환경변수나 Docker secret으로 주고 있습니다. 복원하려면 같은 키가
            필요하니 따로 보관하세요.
          </AlertDescription>
        </Alert>
      )}
      <div className={cn("grid gap-4", !narrow && "md:grid-cols-2")}>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>상태</CardTitle>
            <Button
              size="sm"
              onClick={() => run.mutate()}
              disabled={!status.configured || r !== null || run.isPending}
              data-testid="backup-now"
            >
              <PlayIcon /> 지금 백업
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {r !== null ? (
              <div data-testid="backup-running">
                <p>
                  {KIND_LABEL[r.kind]} 중 · {r.targetName ?? ""}
                </p>
                <Progress value={r.progress ?? 0} className="mt-1" />
              </div>
            ) : last === null ? (
              <p className="text-muted-foreground">아직 백업하지 않았습니다</p>
            ) : (
              <div className="flex flex-col gap-1" data-testid="backup-last">
                <p className="flex flex-wrap items-center gap-2">
                  마지막 백업 <RunStatus status={last.status} />{" "}
                  {formatDate(last.finishedAt ?? last.startedAt)}
                </p>
                {last.status === "ok" && (
                  <p className="text-muted-foreground">
                    스냅샷 {last.snapshotId?.slice(0, 8)} · 전체 {formatBytes(last.totalBytes)} ·
                    새로 올림 {formatBytes(last.bytesAdded)} · 파일 {last.files ?? "-"}개
                  </p>
                )}
                {last.message !== null && (
                  <p className="text-xs text-muted-foreground">{last.message}</p>
                )}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              마지막 성공 {formatDate(status.lastSuccessAt)} · 다음 정기 백업{" "}
              {formatDate(status.nextRunAt)}
            </p>
            <Button
              variant="link"
              size="sm"
              className="self-start px-0"
              onClick={() => onTab("runs")}
            >
              실행 기록 보기
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>준비</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span>백업 암호</span>
              <span className="flex items-center gap-2">
                <Badge
                  variant={status.passwordSet ? "secondary" : "destructive"}
                  data-testid="backup-password-state"
                >
                  {status.passwordSet ? "설정됨" : "필요"}
                </Badge>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPwOpen(true)}
                  data-testid="backup-password-open"
                >
                  {status.passwordSet ? "바꾸기" : "설정"}
                </Button>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>저장소</span>
              <Button size="sm" variant="outline" onClick={() => onTab("targets")}>
                저장소 관리
              </Button>
            </div>
            <div>
              <p className="mb-1">백업 대상</p>
              <div className="flex flex-wrap gap-1">
                <Badge variant="outline">데이터베이스</Badge>
                {status.sources.map((s) => (
                  <Badge key={s} variant="outline">
                    {SOURCE_LABEL[s] ?? s}
                  </Badge>
                ))}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                검색 인덱스, 썸네일 캐시, 모델 파일, 임시 파일은 다시 만들 수 있어 넣지 않습니다.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
      <PasswordDialog open={pwOpen} onOpenChange={setPwOpen} changing={status.passwordSet} />
    </div>
  );
}

function PasswordDialog({
  open,
  onOpenChange,
  changing,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  changing: boolean;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [stored, setStored] = useState(false);
  const save = useMutation({
    mutationFn: () => host.withReauth(() => backupApi.setPassword(pw)),
    onSuccess: () => {
      host.toast({ title: "백업 암호를 저장했습니다", severity: "success" });
      setPw("");
      setAgain("");
      setStored(false);
      onOpenChange(false);
      void qc.invalidateQueries({ queryKey: ["backup"] });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const valid = pw.length >= 12 && pw === again && stored;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="backup-password-dialog">
        <DialogHeader>
          <DialogTitle>{changing ? "백업 암호 바꾸기" : "백업 암호 설정"}</DialogTitle>
          <DialogDescription>
            백업은 이 암호로 암호화됩니다. 정기 실행을 위해 서버에도 암호화해 두지만,{" "}
            <strong>서버가 없어지면 이 암호가 있어야만 복원할 수 있습니다.</strong>
            {changing && " 이미 만든 저장소의 암호도 함께 바뀝니다."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="bk-pw">암호 (12자 이상)</Label>
            <Input
              id="bk-pw"
              type="password"
              autoComplete="new-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="bk-pw2">한 번 더</Label>
            <Input
              id="bk-pw2"
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
            {again !== "" && again !== pw && (
              <p className="text-xs text-destructive">두 입력이 다릅니다</p>
            )}
          </div>
          <label className="flex items-start gap-2 rounded-md border border-amber-400/60 bg-amber-500/10 p-2 text-sm">
            <Checkbox
              checked={stored}
              onCheckedChange={(c) => setStored(c === true)}
              data-testid="backup-password-stored"
            />
            <span>
              이 암호를 비밀번호 관리자나 종이 등 서버 밖에 따로 보관했습니다. 잃어버리면 백업을 열
              수 없다는 것을 이해합니다.
            </span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button
            disabled={!valid || save.isPending}
            onClick={() => save.mutate()}
            data-testid="backup-password-save"
          >
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
