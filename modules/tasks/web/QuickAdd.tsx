import { useHost } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Input } from "@desk/ui/components/input";
import { PlusIcon } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { describeRrule, parseQuickAdd, type QuickAdd as Parsed } from "../shared/quick-add.ts";
import { PRIORITY_LABELS, type Project, type TaskInput } from "../shared/types.ts";
import { browserTz, dueLabel, errorMessage, tasksApi } from "./api.ts";

// 빠른 추가 입력창 (T10.8): 자연어 마감, #태그, +프로젝트, !우선순위, 반복

/** 해석 결과 → 만들 할 일. `+프로젝트`가 없으면 새로 만든다 */
export async function quickAddInput(
  p: Parsed,
  projects: Project[],
  defaults: Partial<TaskInput> = {},
): Promise<TaskInput> {
  let projectId = defaults.projectId ?? null;
  if (p.projectName !== null) {
    const hit = projects.find((x) => x.name === p.projectName && !x.archived);
    projectId = hit?.id ?? (await tasksApi.createProject(p.projectName)).id;
  }
  return {
    ...defaults,
    title: p.title,
    tags: [...new Set([...(defaults.tags ?? []), ...p.tags])],
    projectId,
    priority: p.priority ?? defaults.priority ?? 0,
    dueDate: p.dueDate ?? defaults.dueDate ?? null,
    dueTime: p.dueTime,
    tz: p.dueTime === null ? null : browserTz(),
    rrule: p.rrule,
  };
}

export function QuickAdd({
  projects,
  today,
  defaults,
  onCreated,
  inputRef,
}: {
  projects: Project[];
  today: string;
  defaults: Partial<TaskInput>;
  onCreated: (id: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const host = useHost();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const own = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? own;
  const parsed = text.trim() === "" ? null : parseQuickAdd(text);

  const submit = async () => {
    if (parsed === null || parsed.title === "" || busy) return;
    setBusy(true);
    try {
      const t = await tasksApi.create(await quickAddInput(parsed, projects, defaults));
      setText("");
      onCreated(t.id);
    } catch (err) {
      host.toast({
        title: "할 일을 만들지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      });
    } finally {
      setBusy(false);
      ref.current?.focus();
    }
  };

  return (
    <div className="border-b px-3 py-2">
      <div className="flex items-center gap-2">
        <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
        <Input
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder="할 일 추가 — 예: 내일 오후 3시 보고서 #업무 +분기보고 !높음 매주"
          aria-label="빠른 추가"
          className="h-8 border-0 shadow-none focus-visible:ring-0"
          disabled={busy}
        />
      </div>
      {parsed !== null && (
        <div
          className="mt-1 flex flex-wrap items-center gap-1 pl-6 text-xs"
          data-testid="quick-add-preview"
        >
          <span className="font-medium">{parsed.title || "(제목 없음)"}</span>
          {parsed.dueDate !== null && (
            <Badge variant="secondary">
              📅 {dueLabel({ dueDate: parsed.dueDate, dueTime: parsed.dueTime }, today)}
            </Badge>
          )}
          {parsed.rrule !== null && (
            <Badge variant="secondary">🔁 {describeRrule(parsed.rrule)}</Badge>
          )}
          {parsed.priority !== null && (
            <Badge variant="secondary">! {PRIORITY_LABELS[parsed.priority]}</Badge>
          )}
          {parsed.projectName !== null && (
            <Badge variant="secondary">
              + {parsed.projectName}
              {projects.some((p) => p.name === parsed.projectName) ? "" : " (새 프로젝트)"}
            </Badge>
          )}
          {parsed.tags.map((t) => (
            <Badge key={t} variant="outline">
              #{t}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
