import { useHost } from "@desk/module-sdk/web";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@desk/ui/components/alert-dialog";
import { Button } from "@desk/ui/components/button";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TimerIcon, TimerOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { agentApi, errorMessage } from "./api.ts";

// 10분 자동 승인 (ADR 063): 켜면 이 대화의 승인 요청(삭제·외부 동작 포함)을 묻지 않고 실행한다.
// 켤 때 확인 창과 본인 확인을 거치고, 켜진 동안은 남은 시간을 보여 주며 누르면 끈다.

function remainingText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function AutoApproveButton({ runId, until }: { runId: string; until: string | null }) {
  const host = useHost();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const untilMs = until === null ? null : new Date(until).getTime();
  const active = untilMs !== null && untilMs > nowMs;

  useEffect(() => {
    const t = setInterval(() => {
      const n = Date.now();
      setNowMs(n);
      if (untilMs === null || n >= untilMs) {
        clearInterval(t);
        if (untilMs !== null) void qc.invalidateQueries({ queryKey: ["agent", "run", runId] });
      }
    }, 1000);
    return () => clearInterval(t);
  }, [untilMs, runId, qc]);

  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      host.withReauth(() => agentApi.setAutoApprove(runId, enabled)),
    onSuccess: async () => {
      setError(null);
      setNowMs(Date.now());
      await qc.invalidateQueries({ queryKey: ["agent", "run", runId] });
      await qc.invalidateQueries({ queryKey: ["agent", "runs"] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <>
      {active ? (
        <Button
          size="sm"
          variant="destructive"
          onClick={() => toggle.mutate(false)}
          disabled={toggle.isPending}
          title="누르면 자동 승인을 끕니다"
          data-testid="auto-approve-off"
        >
          <TimerOffIcon />
          자동 승인 {remainingText(untilMs - nowMs)}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setConfirm(true)}
          disabled={toggle.isPending}
          title="10분 동안 이 대화의 승인 요청을 묻지 않고 실행합니다"
          data-testid="auto-approve-on"
        >
          <TimerIcon />
          10분 자동 승인
        </Button>
      )}
      {error !== null && (
        <span className="max-w-48 truncate text-xs text-destructive" role="alert" title={error}>
          {error}
        </span>
      )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>10분 동안 자동 승인할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              이 대화에서 에이전트가 요청하는 모든 동작을 묻지 않고 실행합니다. 파일 삭제, 메일 발송
              같은 되돌리기 어려운 동작도 포함됩니다. 대기 중인 승인 요청도 함께 승인합니다. 언제든
              버튼을 다시 눌러 끌 수 있습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => toggle.mutate(true)}>
              본인 확인 후 켜기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
