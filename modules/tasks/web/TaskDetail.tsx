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
import { Checkbox } from "@desk/ui/components/checkbox";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  LinkIcon,
  Trash2Icon,
  Unlink2Icon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { describeRrule, REPEAT_PRESETS } from "../shared/quick-add.ts";
import {
  LINK_KIND_LABELS,
  MAX_TASK_DEPTH,
  PRIORITY_LABELS,
  STATUS_LABELS,
  TASK_STATUSES,
  type Project,
  type TaskDetail as Detail,
  type TaskPatch,
} from "../shared/types.ts";
import { browserTz, errorMessage, tasksApi } from "./api.ts";

// 할 일 상세 편집 (T10.6): 필드, 반복, 미리 알림, 하위 작업, 링크(T10.5)

const REMINDERS: Array<{ value: string; label: string }> = [
  { value: "default", label: "기본값" },
  { value: "-1", label: "알리지 않음" },
  { value: "0", label: "마감 시각에" },
  { value: "10", label: "10분 전" },
  { value: "30", label: "30분 전" },
  { value: "60", label: "1시간 전" },
  { value: "1440", label: "1일 전" },
];

function parseUri(uri: string): { appId: string; params: Record<string, string> } | null {
  const m = /^\/app\/([a-z][a-z0-9-]{1,31})(?:\?(.*))?$/.exec(uri);
  if (m === null) return null;
  return { appId: m[1] ?? "", params: Object.fromEntries(new URLSearchParams(m[2] ?? "")) };
}

export function TaskDetailPanel({
  id,
  projects,
  onSelect,
  onClose,
  fullWidth = false,
}: {
  id: string;
  projects: Project[];
  onSelect: (id: string) => void;
  onClose: () => void;
  /** 좁은 화면: 목록 대신 전체 폭으로 (T13.6) */
  fullWidth?: boolean;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["task", id], queryFn: () => tasksApi.detail(id) });
  const [removing, setRemoving] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["tasks"] });
    void qc.invalidateQueries({ queryKey: ["task"] });
    void qc.invalidateQueries({ queryKey: ["projects"] });
  };
  const fail = (title: string) => (err: unknown) =>
    host.toast({ title, body: errorMessage(err), severity: "error" });
  const patch = useMutation({
    mutationFn: (p: TaskPatch) => tasksApi.update(id, p),
    onSuccess: refresh,
    onError: fail("바꾸지 못했습니다"),
  });
  const toggle = useMutation({
    mutationFn: async ({ tid, done }: { tid: string; done: boolean }) => {
      if (done) await tasksApi.complete(tid);
      else await tasksApi.reopen(tid);
    },
    onSuccess: refresh,
    onError: fail("바꾸지 못했습니다"),
  });
  const addSub = useMutation({
    mutationFn: (title: string) => tasksApi.create({ title, parentId: id }),
    onSuccess: refresh,
    onError: fail("하위 작업을 만들지 못했습니다"),
  });
  const removeLink = useMutation({
    mutationFn: (linkId: string) => tasksApi.removeLink(id, linkId),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => tasksApi.remove(id),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: fail("지우지 못했습니다"),
  });

  const t: Detail | undefined = q.data;
  if (t === undefined)
    return (
      <aside
        className={cn(
          "w-96 shrink-0 border-l p-4 text-sm text-muted-foreground",
          fullWidth && "w-full border-l-0",
        )}
      >
        {q.isError ? errorMessage(q.error) : "불러오는 중…"}
      </aside>
    );
  const depth = t.ancestors.length + 1;

  return (
    <aside
      className={cn(
        "flex w-96 shrink-0 flex-col overflow-y-auto border-l",
        fullWidth && "w-full border-l-0",
      )}
      aria-label="할 일 상세"
      data-testid="task-detail"
    >
      <div className="flex items-center gap-1 border-b px-3 py-2 text-xs text-muted-foreground">
        {t.ancestors.map((a) => (
          <button
            key={a.id}
            type="button"
            className="inline-flex max-w-28 items-center truncate hover:text-foreground"
            onClick={() => onSelect(a.id)}
          >
            {a.title}
            <ChevronRightIcon className="size-3" />
          </button>
        ))}
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" onClick={onClose} aria-label="상세 닫기">
          <XIcon />
        </Button>
      </div>
      <div className="space-y-3 p-3">
        <Input
          key={`title-${t.updatedAt}`}
          defaultValue={t.title}
          aria-label="제목"
          className="text-base font-medium"
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== "" && v !== t.title) patch.mutate({ title: v });
          }}
        />
        <div className="grid grid-cols-2 gap-2">
          <Field label="상태">
            <Select
              value={t.status}
              onValueChange={(v) =>
                patch.mutate({ status: TASK_STATUSES.find((s) => s === v) ?? "todo" })
              }
            >
              <SelectTrigger aria-label="상태" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TASK_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="우선순위">
            <Select
              value={String(t.priority)}
              onValueChange={(v) => patch.mutate({ priority: Number(v) })}
            >
              <SelectTrigger aria-label="우선순위" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRIORITY_LABELS.map((l, i) => (
                  <SelectItem key={l} value={String(i)}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="마감 날짜">
            <Input
              type="date"
              aria-label="마감 날짜"
              value={t.dueDate ?? ""}
              onChange={(e) =>
                patch.mutate(
                  e.target.value === ""
                    ? { dueDate: null, dueTime: null, rrule: null }
                    : { dueDate: e.target.value },
                )
              }
            />
          </Field>
          <Field label="시각">
            <Input
              type="time"
              aria-label="마감 시각"
              value={t.dueTime ?? ""}
              disabled={t.dueDate === null}
              onChange={(e) =>
                patch.mutate(
                  e.target.value === ""
                    ? { dueTime: null }
                    : { dueTime: e.target.value, tz: t.tz ?? browserTz() },
                )
              }
            />
          </Field>
          <Field label="반복">
            <Select
              value={
                REPEAT_PRESETS.find((p) => p.rrule === t.rrule)?.label ??
                (t.rrule === null ? "반복 안 함" : "custom")
              }
              onValueChange={(v) => {
                const p = REPEAT_PRESETS.find((x) => x.label === v);
                if (p !== undefined) patch.mutate({ rrule: p.rrule });
              }}
              disabled={t.dueDate === null}
            >
              <SelectTrigger aria-label="반복" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REPEAT_PRESETS.map((p) => (
                  <SelectItem key={p.label} value={p.label}>
                    {p.label}
                  </SelectItem>
                ))}
                {t.rrule !== null && !REPEAT_PRESETS.some((p) => p.rrule === t.rrule) && (
                  <SelectItem value="custom">{describeRrule(t.rrule)}</SelectItem>
                )}
              </SelectContent>
            </Select>
          </Field>
          <Field label="미리 알림">
            <Select
              value={t.reminder === null ? "default" : String(t.reminder)}
              onValueChange={(v) => patch.mutate({ reminder: v === "default" ? null : Number(v) })}
              disabled={t.dueDate === null}
            >
              <SelectTrigger aria-label="미리 알림" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REMINDERS.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {t.rrule !== null && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              checked={t.repeatFrom === "completed"}
              onCheckedChange={(v) =>
                patch.mutate({ repeatFrom: v === true ? "completed" : "due" })
              }
            />
            완료한 날을 기준으로 다음 마감을 정한다
          </label>
        )}
        <Field label="프로젝트">
          <Select
            value={t.projectId ?? "none"}
            onValueChange={(v) => patch.mutate({ projectId: v === "none" ? null : v })}
          >
            <SelectTrigger aria-label="프로젝트" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">(없음)</SelectItem>
              {projects
                .filter((p) => !p.archived || p.id === t.projectId)
                .map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="태그 (쉼표로 구분)">
          <Input
            key={`tags-${t.updatedAt}`}
            defaultValue={t.tags.join(", ")}
            aria-label="태그"
            onBlur={(e) => {
              const tags = e.target.value
                .split(/[,\s]+/)
                .map((x) => x.replace(/^#/, "").trim())
                .filter((x) => x !== "");
              if (tags.join(",") !== t.tags.join(",")) patch.mutate({ tags });
            }}
          />
        </Field>
        <Field label="메모">
          <Textarea
            key={`notes-${t.updatedAt}`}
            defaultValue={t.notes}
            aria-label="메모"
            rows={5}
            onBlur={(e) => {
              if (e.target.value !== t.notes) patch.mutate({ notes: e.target.value });
            }}
          />
        </Field>

        <section>
          <h4 className="mb-1 text-xs font-medium text-muted-foreground">
            하위 작업 {t.subtasks.length > 0 && `(${t.subtaskDone}/${t.subtaskCount})`}
          </h4>
          <ul className="space-y-0.5">
            {t.subtasks.map((s) => (
              <li key={s.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={s.status === "done"}
                  onCheckedChange={(v) => toggle.mutate({ tid: s.id, done: v === true })}
                  aria-label={`${s.title} 완료`}
                  className="rounded-full"
                />
                <button
                  type="button"
                  className={cn(
                    "min-w-0 flex-1 truncate text-left hover:underline",
                    s.status === "done" && "text-muted-foreground line-through",
                  )}
                  onClick={() => onSelect(s.id)}
                >
                  {s.title}
                </button>
              </li>
            ))}
          </ul>
          {depth < MAX_TASK_DEPTH ? (
            <Input
              placeholder="하위 작업 추가"
              aria-label="하위 작업 추가"
              className="mt-1 h-7"
              onKeyDown={(e) => {
                const el = e.currentTarget;
                if (e.key === "Enter" && !e.nativeEvent.isComposing && el.value.trim() !== "") {
                  addSub.mutate(el.value.trim());
                  el.value = "";
                }
              }}
            />
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              하위 작업은 {MAX_TASK_DEPTH}단계까지 만들 수 있습니다.
            </p>
          )}
        </section>

        <section>
          <h4 className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <LinkIcon className="size-3" />
            연결된 항목
          </h4>
          {t.links.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              메일/메모 화면의 "할 일로 만들기"로 연결합니다.
            </p>
          ) : (
            <ul className="space-y-1" data-testid="task-links">
              {t.links.map((l) => (
                <li key={l.id} className="flex items-center gap-2 text-sm">
                  <span className="rounded bg-muted px-1 text-[10px]">
                    {LINK_KIND_LABELS[l.kind]}
                  </span>
                  {l.broken ? (
                    <span
                      className="min-w-0 flex-1 truncate text-muted-foreground line-through"
                      title="대상을 찾을 수 없습니다"
                    >
                      <Unlink2Icon className="mr-1 inline size-3" />
                      {l.title} (끊김)
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-left hover:underline"
                      onClick={() => {
                        const target = l.uri === null ? null : parseUri(l.uri);
                        if (target !== null) host.openApp(target.appId, target.params);
                      }}
                    >
                      {l.title}
                      <ExternalLinkIcon className="size-3 shrink-0" />
                    </button>
                  )}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="연결 끊기"
                    onClick={() => removeLink.mutate(l.id)}
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
          <span>만든 날 {new Date(t.createdAt).toLocaleDateString("ko-KR")}</span>
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            onClick={() => setRemoving(true)}
          >
            <Trash2Icon />
            지우기
          </Button>
        </div>
      </div>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>할 일을 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {t.title}
              {t.subtasks.length > 0 && ` (하위 작업 ${t.subtasks.length}개 포함)`} — 되돌릴 수
              없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>지우기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}
