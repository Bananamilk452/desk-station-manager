import { useHost } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Input } from "@desk/ui/components/input";
import { cn } from "@desk/ui/lib/utils";
import { CheckCircle2Icon, CircleIcon, ListTodoIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { parseQuickAdd } from "../shared/quick-add.ts";
import type { LinkKind, TaskItem } from "../shared/types.ts";
import { dueLabel, errorMessage, tasksApi } from "./api.ts";
import { quickAddInput } from "./QuickAdd.tsx";

// 다른 앱(메일/메모/일정/파일)에 넣는 "연결된 할 일"과 "할 일로 만들기" (T10.5, T10.11)

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** 이 항목에 연결된 할 일 목록. 할 일 모듈이 없거나 실패하면 빈 목록 */
export function useLinkedTasks(kind: LinkKind, target: string | null) {
  const [state, setState] = useState<{ key: string; items: TaskItem[] } | null>(null);
  const host = useHost();
  const key = target === null ? null : `${kind}:${target}`;
  const load = useCallback(() => {
    if (target === null) return;
    const k = `${kind}:${target}`;
    void tasksApi
      .linked(kind, target)
      .then((r) => r.items)
      .catch(() => [])
      .then((items) => setState({ key: k, items }));
  }, [kind, target]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => host.events.subscribe("tasks", "changed", load), [host, load]);
  return { items: state !== null && state.key === key ? state.items : [], reload: load };
}

/** "할 일로 만들기" 대화 상자: 제목(빠른 추가 문법)을 고쳐 만들고 원본과 연결한다 */
export function CreateTaskDialog({
  kind,
  target,
  defaultTitle,
  notes,
  onClose,
  onCreated,
}: {
  kind: LinkKind;
  target: string;
  defaultTitle: string;
  notes?: string;
  onClose: () => void;
  onCreated?: (t: TaskItem) => void;
}) {
  const host = useHost();
  const [text, setText] = useState(defaultTitle);
  const [busy, setBusy] = useState(false);
  const parsed = parseQuickAdd(text);
  const submit = async () => {
    if (parsed.title === "" || busy) return;
    setBusy(true);
    try {
      const projects = (await tasksApi.projects()).items;
      const input = await quickAddInput(parsed, projects, {
        notes: notes ?? "",
        links: [{ kind, target }],
      });
      const t = await tasksApi.create(input);
      host.toast({ title: "할 일을 만들었습니다", body: t.title, severity: "success" });
      onCreated?.(t);
      onClose();
    } catch (err) {
      host.toast({
        title: "할 일을 만들지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>할 일로 만들기</DialogTitle>
          <DialogDescription>
            원본과 연결된 할 일을 만듭니다. "내일 3시", "#태그", "+프로젝트", "!높음"을 쓸 수
            있습니다.
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="할 일 제목"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
          }}
        />
        <p className="text-xs text-muted-foreground" data-testid="create-task-preview">
          {parsed.title || "(제목 없음)"}
          {parsed.dueDate !== null &&
            ` · ${dueLabel({ dueDate: parsed.dueDate, dueTime: parsed.dueTime }, todayStr())}`}
          {parsed.tags.map((t) => ` #${t}`).join("")}
          {parsed.projectName !== null && ` +${parsed.projectName}`}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button onClick={() => void submit()} disabled={busy || parsed.title === ""}>
            만들기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 연결된 할 일 줄 (작게). 누르면 할 일 앱에서 연다 */
export function LinkedTasks({ items, className }: { items: TaskItem[]; className?: string }) {
  const host = useHost();
  if (items.length === 0) return null;
  const today = todayStr();
  return (
    <div
      className={cn("flex flex-wrap items-center gap-1.5 text-xs", className)}
      data-testid="linked-tasks"
    >
      <ListTodoIcon className="size-3.5 text-muted-foreground" aria-label="연결된 할 일" />
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          className="inline-flex max-w-64 items-center gap-1 rounded-full border px-2 py-0.5 hover:bg-accent"
          onClick={() => host.openApp("tasks", { task: t.id })}
        >
          {t.status === "done" ? (
            <CheckCircle2Icon className="size-3 text-primary" />
          ) : (
            <CircleIcon className="size-3" />
          )}
          <span
            className={cn("truncate", t.status === "done" && "line-through text-muted-foreground")}
          >
            {t.title}
          </span>
          {t.dueDate !== null && t.status !== "done" && (
            <span className="text-muted-foreground">{dueLabel(t, today)}</span>
          )}
        </button>
      ))}
    </div>
  );
}
