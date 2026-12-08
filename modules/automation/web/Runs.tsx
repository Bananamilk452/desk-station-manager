import { useHost } from "@desk/module-sdk/web";
import type { RunSummary } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BotIcon, CheckIcon, ShieldAlertIcon, SquareIcon, XIcon } from "lucide-react";
import { automationApi } from "./api.ts";
import {
  errorMessage,
  formatCost,
  formatDate,
  ModeBadge,
  PreviewBox,
  StatusBadge,
} from "./common.tsx";

// 실행 기록 (T12.13): 동작별 결과, 비용, 승인 대기(승인/거부), 에이전트 run 링크

export function RunList({
  runs,
  selected,
  onSelect,
  narrow = false,
}: {
  runs: RunSummary[];
  selected: string | null;
  onSelect: (id: string) => void;
  narrow?: boolean;
}) {
  if (runs.length === 0)
    return <p className="p-4 text-sm text-muted-foreground">실행 기록이 없습니다.</p>;
  return (
    <ul className="flex flex-col divide-y" data-testid="run-list">
      {runs.map((r) => (
        <li key={r.id}>
          <button
            type="button"
            data-testid="run-item"
            onClick={() => onSelect(r.id)}
            className={cn(
              "flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm hover:bg-accent",
              narrow && "py-3",
              selected === r.id && "bg-accent",
            )}
          >
            <span className="flex w-full items-center gap-2">
              <StatusBadge status={r.status} />
              <span className="truncate font-medium">{r.ruleName}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {formatDate(r.createdAt)}
              </span>
            </span>
            <span className="flex w-full gap-2 truncate text-xs text-muted-foreground">
              {r.triggerSummary ?? r.triggerType}
              {r.tainted && <span title="외부 콘텐츠를 읽음">· 외부 콘텐츠</span>}
              {r.cost !== null && <span>· {formatCost(r.cost)}</span>}
              {r.error !== null && <span className="text-destructive">· {r.error}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function RunDetailView({ id, narrow = false }: { id: string; narrow?: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const run = useQuery({
    queryKey: ["automation", "run", id],
    queryFn: () => automationApi.run(id),
    refetchInterval: (q) =>
      q.state.data !== undefined &&
      ["queued", "running", "waiting_agent"].includes(q.state.data.status)
        ? 1500
        : false,
  });
  const decide = useMutation({
    mutationFn: (approved: boolean) =>
      run.data?.requiresReauth === true && approved
        ? host.withReauth(() => automationApi.decide(id, approved))
        : automationApi.decide(id, approved),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["automation"] }),
    onError: (err) =>
      host.toast({ title: "처리하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const stop = useMutation({
    mutationFn: () => automationApi.stop(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["automation"] }),
  });
  const r = run.data;
  if (r === undefined) return <p className="p-4 text-sm text-muted-foreground">불러오는 중…</p>;
  const active = ["queued", "running", "waiting_approval", "waiting_agent"].includes(r.status);
  return (
    <div className={cn("flex flex-col gap-3 p-3", narrow && "pt-0")} data-testid="run-detail">
      <Card size={narrow ? "sm" : "default"}>
        <CardHeader className="pb-2">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <StatusBadge status={r.status} />{" "}
            <span className="min-w-0 break-words">{r.ruleName}</span>
            {active && (
              <Button
                size="sm"
                variant="ghost"
                className={cn("ml-auto", narrow && "touch-target")}
                onClick={() => stop.mutate()}
              >
                <SquareIcon /> 중지
              </Button>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent
          className={cn(
            "grid grid-cols-[8rem_1fr] gap-x-2 gap-y-1 text-xs",
            narrow && "grid-cols-[6rem_minmax(0,1fr)] break-words",
          )}
        >
          <span className="text-muted-foreground">트리거</span>
          <span>{r.triggerSummary ?? r.triggerType}</span>
          <span className="text-muted-foreground">시작 / 끝</span>
          <span>
            {formatDate(r.createdAt)} / {formatDate(r.finishedAt)}
          </span>
          <span className="text-muted-foreground">LLM 비용</span>
          <span>{formatCost(r.cost)}</span>
          {r.tainted && (
            <>
              <span className="text-muted-foreground">외부 콘텐츠</span>
              <span>읽음 — 이후 외부 발송 같은 동작은 항상 승인과 본인 확인이 필요합니다</span>
            </>
          )}
          {r.depth > 0 && (
            <>
              <span className="text-muted-foreground">연쇄 깊이</span>
              <span>{r.depth} (다른 자동화가 일으킴)</span>
            </>
          )}
          {r.error !== null && (
            <>
              <span className="text-muted-foreground">오류</span>
              <span className="text-destructive">{r.error}</span>
            </>
          )}
        </CardContent>
      </Card>
      {r.steps.map((s, i) => (
        <Card
          key={s.id}
          size={narrow ? "sm" : "default"}
          data-testid="run-step"
          data-status={s.status}
        >
          <CardContent className="flex flex-col gap-1 pt-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex size-5 items-center justify-center rounded-full bg-muted text-[11px]">
                {i + 1}
              </span>
              <span className="font-medium">{s.name}</span>
              <span className="text-xs text-muted-foreground">{s.status}</span>
              <ModeBadge mode={s.mode} />
              {s.cost !== null && (
                <span className="ml-auto text-xs text-muted-foreground">{formatCost(s.cost)}</span>
              )}
            </div>
            {s.summary !== null && (
              <p className="line-clamp-4 text-xs whitespace-pre-wrap text-muted-foreground">
                {s.summary}
              </p>
            )}
            {s.error !== null && <p className="text-xs text-destructive">{s.error}</p>}
            {s.agentRunId !== null && (
              <div>
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto p-0 text-xs"
                  onClick={() => host.openApp("agent", { run: s.agentRunId ?? "" })}
                >
                  <BotIcon /> 에이전트 실행 보기
                </Button>
              </div>
            )}
            {s.preview !== null && <PreviewBox preview={s.preview} />}
            {r.status === "waiting_approval" && r.pendingStep === s.id && (
              <div
                className="mt-2 flex flex-wrap items-center gap-2"
                data-testid="approval-actions"
              >
                {r.requiresReauth && (
                  <span className="flex items-center gap-1 text-xs text-destructive">
                    <ShieldAlertIcon className="size-3.5" /> 본인 확인 후 승인
                  </span>
                )}
                <Button
                  size={narrow ? "lg" : "sm"}
                  className={cn(narrow && "touch-target flex-1")}
                  onClick={() => decide.mutate(true)}
                  disabled={decide.isPending}
                >
                  <CheckIcon /> 승인
                </Button>
                <Button
                  size={narrow ? "lg" : "sm"}
                  className={cn(narrow && "touch-target flex-1")}
                  variant="outline"
                  onClick={() => decide.mutate(false)}
                  disabled={decide.isPending}
                >
                  <XIcon /> 거부
                </Button>
                {r.approvalExpiresAt !== null && (
                  <span className="text-xs text-muted-foreground">
                    기한 {formatDate(r.approvalExpiresAt)}
                  </span>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
