import { Checkbox } from "@desk/ui/components/checkbox";
import { cn } from "@desk/ui/lib/utils";
import { FlagIcon, LinkIcon, ListTreeIcon, RepeatIcon } from "lucide-react";
import type { Project, TaskItem } from "../shared/types.ts";
import { dueLabel, isOverdue, PRIORITY_COLORS } from "./api.ts";

// 목록 한 줄: 완료 체크, 제목, 마감, 우선순위, 반복, 하위 작업/링크 수, 프로젝트, 태그

export function TaskRow({
  task,
  today,
  project,
  selected,
  onSelect,
  onToggle,
  compact = false,
}: {
  task: TaskItem;
  today: string;
  project: Project | undefined;
  selected: boolean;
  onSelect: () => void;
  onToggle: (done: boolean) => void;
  compact?: boolean;
}) {
  const done = task.status === "done" || task.status === "cancelled";
  const overdue = isOverdue(task, today);
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="task-row"
      data-task-id={task.id}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter") onSelect();
      }}
      className={cn(
        "group flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/60",
        selected && "bg-accent",
      )}
    >
      <Checkbox
        checked={done}
        onClick={(e) => e.stopPropagation()}
        onCheckedChange={(v) => onToggle(v === true)}
        aria-label={`${task.title} 완료`}
        className="mt-0.5 rounded-full"
      />
      <div className="min-w-0 flex-1">
        <div className={cn("truncate", done && "text-muted-foreground line-through")}>
          {task.status === "doing" && (
            <span className="mr-1 rounded bg-primary/15 px-1 text-[10px] text-primary">
              진행 중
            </span>
          )}
          {task.title}
        </div>
        {!compact && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {task.dueDate !== null && (
              <span className={cn(overdue && "font-medium text-destructive")}>
                {dueLabel(task, today)}
              </span>
            )}
            {task.rrule !== null && <RepeatIcon className="size-3" aria-label="반복" />}
            {task.subtaskCount > 0 && (
              <span className="inline-flex items-center gap-0.5">
                <ListTreeIcon className="size-3" />
                {task.subtaskDone}/{task.subtaskCount}
              </span>
            )}
            {task.linkCount > 0 && (
              <span className="inline-flex items-center gap-0.5">
                <LinkIcon className="size-3" />
                {task.linkCount}
              </span>
            )}
            {project !== undefined && (
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-full" style={{ background: project.color }} />
                {project.name}
              </span>
            )}
            {task.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </div>
        )}
      </div>
      {task.priority > 0 && (
        <FlagIcon
          className={cn("mt-0.5 size-3.5 shrink-0", PRIORITY_COLORS[task.priority])}
          aria-label={`우선순위 ${task.priority}`}
        />
      )}
    </div>
  );
}
