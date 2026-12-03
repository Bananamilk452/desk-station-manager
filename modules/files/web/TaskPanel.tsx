import { Button } from "@desk/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@desk/ui/components/popover";
import { Progress } from "@desk/ui/components/progress";
import { cn } from "@desk/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon, ListChecksIcon, LoaderIcon, XCircleIcon, XIcon } from "lucide-react";
import { formatBytes } from "../shared/kinds.ts";
import type { TaskInfo } from "../shared/types.ts";
import { filesApi } from "./api.ts";

// 작업 진행 패널 (T2.23): 복사/이동/삭제/업로드/압축 진행률과 취소. SSE `task` 이벤트로 갱신된다.

export const TASKS_KEY = ["files", "tasks"] as const;

export function mergeTask(list: TaskInfo[] | undefined, task: TaskInfo): TaskInfo[] {
  const prev = (list ?? []).find((t) => t.id === task.id);
  // SSE 완료 이벤트가 HTTP 응답(시작 시점 상태)보다 먼저 올 수 있다. 끝난 상태를 진행 중으로 되돌리지 않는다.
  if (prev !== undefined && prev.state !== "running" && task.state === "running") return list ?? [];
  const rest = (list ?? []).filter((t) => t.id !== task.id);
  return [task, ...rest].toSorted((a, b) => b.createdAt - a.createdAt).slice(0, 50);
}

export function useTasks() {
  return useQuery({
    queryKey: TASKS_KEY,
    queryFn: async () => (await filesApi.tasks()).items,
    refetchInterval: (q) =>
      (q.state.data ?? []).some((t) => t.state === "running") ? 5000 : false,
  });
}

export function percent(t: TaskInfo): number {
  if (t.state !== "running") return 100;
  if (t.bytesTotal > 0) return Math.min(100, Math.round((t.bytesDone / t.bytesTotal) * 100));
  if (t.total > 0) return Math.min(100, Math.round((t.done / t.total) * 100));
  return 0;
}

export function TaskPanel() {
  const tasks = useTasks();
  const queryClient = useQueryClient();
  const list = tasks.data ?? [];
  const running = list.filter((t) => t.state === "running");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="작업"
          className="relative"
          data-testid="tasks-button"
        >
          {running.length > 0 ? (
            <LoaderIcon className="animate-spin text-primary" />
          ) : (
            <ListChecksIcon />
          )}
          {running.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">
              {running.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0" data-testid="task-panel">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <p className="text-sm font-medium">작업</p>
          <Button
            variant="ghost"
            size="xs"
            disabled={list.every((t) => t.state === "running")}
            onClick={() => {
              void filesApi
                .clearTasks()
                .then(() => queryClient.invalidateQueries({ queryKey: TASKS_KEY }));
            }}
          >
            끝난 작업 지우기
          </Button>
        </div>
        <div className="max-h-80 overflow-y-auto">
          {list.length === 0 && (
            <p className="p-4 text-center text-sm text-muted-foreground">
              진행 중인 작업이 없습니다
            </p>
          )}
          {list.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TaskRow({ task: t }: { task: TaskInfo }) {
  const p = percent(t);
  return (
    <div className="border-b px-3 py-2 last:border-b-0" data-testid="task-row" data-state={t.state}>
      <div className="flex items-center gap-2">
        {t.state === "running" && (
          <LoaderIcon className="size-4 shrink-0 animate-spin text-primary" />
        )}
        {t.state === "done" && <CheckCircle2Icon className="size-4 shrink-0 text-emerald-500" />}
        {(t.state === "failed" || t.state === "cancelled") && (
          <XCircleIcon className="size-4 shrink-0 text-destructive" />
        )}
        <p className="min-w-0 flex-1 truncate text-sm">{t.title}</p>
        {t.state === "running" && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="작업 취소"
            onClick={() => void filesApi.cancelTask(t.id)}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {t.state === "running" && <Progress value={p} className="mt-1.5 h-1.5" />}
      <p
        className={cn(
          "mt-1 truncate text-xs text-muted-foreground",
          t.state === "failed" && "text-destructive",
        )}
      >
        {t.state === "running"
          ? `${p}%${t.bytesTotal > 0 ? ` · ${formatBytes(t.bytesDone)} / ${formatBytes(t.bytesTotal)}` : t.total > 0 ? ` · ${t.done} / ${t.total}` : ""}${t.current === null ? "" : ` · ${t.current}`}`
          : t.state === "done"
            ? `완료${t.skipped > 0 ? ` (건너뜀 ${t.skipped})` : ""}`
            : t.state === "cancelled"
              ? "취소됨"
              : (t.error ?? "실패")}
      </p>
    </div>
  );
}
