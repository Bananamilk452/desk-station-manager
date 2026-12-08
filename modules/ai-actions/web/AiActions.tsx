import { apiErrorSchema } from "@desk/shared";
import { apiRequest, useHost, useNarrow, useShellKind } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Checkbox } from "@desk/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Input } from "@desk/ui/components/input";
import { Spinner } from "@desk/ui/components/spinner";
import { cn } from "@desk/ui/lib/utils";
import { CopyIcon, RefreshCwIcon, ShieldOffIcon, SparklesIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import {
  actionListSchema,
  AI_ACTIONS,
  LANGUAGE_CODES,
  LANGUAGES,
  LENGTH_LABELS,
  LENGTHS,
  runMetaSchema,
  runResultSchema,
  TONE_LABELS,
  TONES,
  type ActionList,
  type AiActionId,
  type AiTargetKind,
  type ExtractItem,
  type RunMeta,
  type RunResult,
} from "../shared/actions.ts";

// AI 액션 화면 조각 (T10.19, T10.20): 메뉴, 실행(SSE), 결과 패널, 추출 항목 편집.
// 결과 패널은 아무것도 저장하지 않는다. 적용은 버튼을 누른 경우에만 각 앱 API로 한다 (SPEC 7.17).

export interface AiTargetRef {
  kind: AiTargetKind;
  id: string;
}

export interface AiRunRequest {
  actionId: AiActionId;
  target: AiTargetRef;
  options: Record<string, unknown>;
  regenerate?: boolean;
}

export interface AiRunState {
  status: "idle" | "running" | "done" | "error";
  request: AiRunRequest | null;
  meta: RunMeta | null;
  text: string;
  result: RunResult | null;
  error: string | null;
}

const IDLE: AiRunState = {
  status: "idle",
  request: null,
  meta: null,
  text: "",
  result: null,
  error: null,
};

/** 액션 목록 (설정의 라벨, 모델 준비 여부) */
export function useAiActionList(): ActionList | null {
  const [list, setList] = useState<ActionList | null>(null);
  useEffect(() => {
    let cancelled = false;
    void apiRequest("/api/ai-actions", { schema: actionListSchema })
      .then((l) => {
        if (!cancelled) setList(l);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return list;
}

/** 이 항목이 AI 금지 폴더 안인가 (null: 확인 중). 금지면 AI 버튼을 숨긴다 */
export function useAiAllowed(target: AiTargetRef | null): boolean | null {
  const kind = target?.kind ?? null;
  const id = target?.id ?? null;
  const key = kind === null || id === null ? null : `${kind}:${id}`;
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ key: string; version: number; allowed: boolean } | null>(
    null,
  );
  useEffect(() => {
    if (kind === null || id === null) return undefined;
    let cancelled = false;
    const k = `${kind}:${id}`;
    const v = version;
    void apiRequest("/api/ai-policies/check", {
      method: "POST",
      body: { refs: [{ kind, id }] },
      schema: z.object({ results: z.array(z.object({ allowed: z.boolean() })) }),
    })
      .then((r) => r.results[0]?.allowed ?? true)
      .catch(() => true)
      .then((allowed) => {
        if (!cancelled) setResult({ key: k, version: v, allowed });
      });
    return () => {
      cancelled = true;
    };
  }, [kind, id, version]);
  useEffect(() => {
    const h = () => setVersion((n) => n + 1);
    window.addEventListener(AI_POLICY_CHANGED, h);
    return () => window.removeEventListener(AI_POLICY_CHANGED, h);
  }, []);
  // 다른 항목의 결과는 쓰지 않는다 (확인 중 = null)
  return result !== null && result.key === key ? result.allowed : null;
}

/** AI 금지 폴더를 바꾼 화면이 다른 화면에 알린다 (같은 창 안) */
export const AI_POLICY_CHANGED = "desk:ai-policy-changed";
export function notifyAiPolicyChanged(): void {
  window.dispatchEvent(new Event(AI_POLICY_CHANGED));
}

/** SSE 응답 조각에서 이벤트를 꺼낸다 (남은 조각은 돌려준다) */
export function parseSseChunk(buf: string): {
  events: Array<{ event: string; data: string }>;
  rest: string;
} {
  const events: Array<{ event: string; data: string }> = [];
  const blocks = buf.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? "";
  for (const b of blocks) {
    let event = "message";
    const data: string[] = [];
    for (const line of b.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length > 0) events.push({ event, data: data.join("\n") });
  }
  return { events, rest };
}

export function useAiRun() {
  const [state, setState] = useState<AiRunState>(IDLE);
  const abort = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
  }, []);
  const reset = useCallback(() => {
    stop();
    setState(IDLE);
  }, [stop]);

  const start = useCallback(
    async (req: AiRunRequest) => {
      stop();
      const ac = new AbortController();
      abort.current = ac;
      setState({ ...IDLE, status: "running", request: req });
      const fail = (error: string) =>
        setState((s) => (s.request === req ? { ...s, status: "error", error } : s));
      try {
        const res = await fetch("/api/ai-actions/run", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(req),
          signal: ac.signal,
        });
        if (!res.ok || res.body === null) {
          const err = apiErrorSchema.safeParse(await res.json().catch(() => null));
          fail(err.success ? err.data.error.message : `실행하지 못했습니다 (${res.status})`);
          return;
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const parsed = parseSseChunk(buf);
          buf = parsed.rest;
          for (const e of parsed.events) {
            const data: unknown = JSON.parse(e.data);
            if (e.event === "meta") {
              const meta = runMetaSchema.parse(data);
              setState((s) => ({ ...s, meta }));
            } else if (e.event === "delta") {
              const t = z.object({ text: z.string() }).parse(data).text;
              setState((s) => ({ ...s, text: s.text + t }));
            } else if (e.event === "result") {
              const result = runResultSchema.parse(data);
              setState((s) => ({
                ...s,
                status: "done",
                result,
                text: result.kind === "text" ? result.text : s.text,
              }));
            } else if (e.event === "error") {
              const err = apiErrorSchema.shape.error.safeParse(data);
              fail(err.success ? err.data.message : "실행하지 못했습니다");
            }
          }
        }
      } catch (err) {
        if (ac.signal.aborted) return;
        fail(err instanceof Error ? err.message : String(err));
      }
    },
    [stop],
  );

  useEffect(() => stop, [stop]);
  return { state, start, stop, reset };
}

/** ✨ AI 메뉴 */
export function AiActionMenu({
  kind,
  allowed,
  onRun,
  size = "sm",
}: {
  kind: AiTargetKind;
  /** false면 AI 금지 표시만 */
  allowed: boolean | null;
  onRun: (actionId: AiActionId, options: Record<string, unknown>) => void;
  size?: "sm" | "xs";
}) {
  const list = useAiActionList();
  // 모바일 셸: 하위 메뉴를 세 단계로 겹치면 폰 화면 밖으로 나가므로 답장 초안은 한 단계로 편다
  const mobile = useShellKind() === "mobile";
  if (allowed === false)
    return (
      <span
        className="inline-flex items-center gap-1 px-2 text-xs text-muted-foreground"
        title="AI 금지 폴더라 AI 액션을 쓸 수 없습니다"
        data-testid="ai-blocked"
      >
        <ShieldOffIcon className="size-3.5" /> AI 금지
      </span>
    );
  const actions = (list?.items ?? []).filter((a) => a.kinds.includes(kind));
  const disabled = list !== null && !list.available;
  const target = list?.translateTarget ?? "en";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size={size} variant="ghost" disabled={allowed === null} data-testid="ai-menu">
          <SparklesIcon /> AI
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs">
          AI 액션 {disabled && "· LLM 설정에서 모델을 고르세요"}
        </DropdownMenuLabel>
        {actions.map((a) => {
          if (a.id === "translate")
            return (
              <DropdownMenuSub key={a.id}>
                <DropdownMenuSubTrigger disabled={disabled}>{a.title}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {LANGUAGE_CODES.map((code) => (
                    <DropdownMenuItem
                      key={code}
                      onSelect={() => onRun("translate", { target: code })}
                    >
                      {LANGUAGES[code]}
                      {code === target && (
                        <span className="ml-auto text-xs text-muted-foreground">기본</span>
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            );
          if (a.id === "reply_draft")
            return (
              <DropdownMenuSub key={a.id}>
                <DropdownMenuSubTrigger disabled={disabled}>{a.title}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {mobile
                    ? TONES.map((tone) => (
                        <DropdownMenuGroup key={tone}>
                          <DropdownMenuLabel className="text-xs text-muted-foreground">
                            {TONE_LABELS[tone]}
                          </DropdownMenuLabel>
                          {LENGTHS.map((length) => (
                            <DropdownMenuItem
                              key={length}
                              onSelect={() => onRun("reply_draft", { tone, length })}
                            >
                              {LENGTH_LABELS[length]}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuGroup>
                      ))
                    : TONES.map((tone) => (
                        <DropdownMenuSub key={tone}>
                          <DropdownMenuSubTrigger>{TONE_LABELS[tone]}</DropdownMenuSubTrigger>
                          <DropdownMenuSubContent>
                            {LENGTHS.map((length) => (
                              <DropdownMenuItem
                                key={length}
                                onSelect={() => onRun("reply_draft", { tone, length })}
                              >
                                {LENGTH_LABELS[length]}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            );
          return (
            <DropdownMenuItem key={a.id} disabled={disabled} onSelect={() => onRun(a.id, {})}>
              {a.title}
              <span className="ml-auto max-w-28 truncate text-[10px] text-muted-foreground">
                {a.description}
              </span>
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[10px] font-normal text-muted-foreground">
          결과는 적용을 누르기 전에는 저장/발송되지 않습니다
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 결과 패널. 텍스트 결과의 적용 버튼은 `actions`로 받는다 */
export function AiResultPanel({
  state,
  onClose,
  onRegenerate,
  actions,
  className,
  hideTextWhenDone = false,
}: {
  state: AiRunState;
  onClose: () => void;
  onRegenerate: () => void;
  actions?: ReactNode;
  className?: string;
  /** 끝나면 텍스트 대신 `actions`만 보여 준다 (diff로 보여 주는 교정/번역) */
  hideTextWhenDone?: boolean;
}) {
  const host = useHost();
  const [rootRef, narrow] = useNarrow();
  if (state.status === "idle" || state.request === null) return null;
  const def = AI_ACTIONS[state.request.actionId];
  const running = state.status === "running";
  // 좁은 화면 (모바일): 머리글 버튼을 손가락으로 누를 수 있는 크기로
  const iconSize = narrow ? "icon-lg" : "icon-xs";
  return (
    <section
      ref={rootRef}
      className={cn("border-b bg-muted/30 px-4 py-2 text-sm", narrow && "px-3", className)}
      aria-label="AI 결과"
      data-testid="ai-result"
    >
      <div className="mb-1 flex items-center gap-2">
        <SparklesIcon className="size-4 shrink-0 text-primary" />
        <span className="shrink-0 font-medium">{def.title}</span>
        {state.meta?.cached === true && (
          <Badge variant="secondary" data-testid="ai-cached">
            저장된 결과
          </Badge>
        )}
        {state.meta !== null && (
          <span className="truncate text-[10px] text-muted-foreground">{state.meta.model}</span>
        )}
        {running && <Spinner className="size-3.5" />}
        <span className="flex-1" />
        {state.status === "done" && state.result?.kind === "text" && (
          <Button
            size={iconSize}
            variant="ghost"
            aria-label="복사"
            onClick={() => {
              void navigator.clipboard.writeText(state.text).then(
                () => host.toast({ title: "복사했습니다", severity: "success" }),
                () => undefined,
              );
            }}
          >
            <CopyIcon />
          </Button>
        )}
        <Button
          size={iconSize}
          variant="ghost"
          aria-label="다시 생성"
          disabled={running}
          onClick={onRegenerate}
        >
          <RefreshCwIcon />
        </Button>
        <Button size={iconSize} variant="ghost" aria-label="AI 결과 닫기" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      {state.status === "error" ? (
        <p className="text-destructive" data-testid="ai-error">
          {state.error}
        </p>
      ) : state.result?.kind === "classify" ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="ai-classify">
          <Badge>{state.result.data.label}</Badge>
          {state.result.data.confidence !== undefined && (
            <span className="text-xs text-muted-foreground">
              확신 {Math.round(state.result.data.confidence * 100)}%
            </span>
          )}
          {state.result.data.reason !== undefined && (
            <span className="text-xs text-muted-foreground">{state.result.data.reason}</span>
          )}
        </div>
      ) : state.result?.kind === "extract" ||
        (hideTextWhenDone && state.status === "done") ? null : (
        <div className="max-h-60 overflow-y-auto whitespace-pre-wrap" data-testid="ai-text">
          {state.text || (running ? "생성 중…" : "")}
        </div>
      )}
      {state.status === "done" && actions !== undefined && (
        <div className="mt-2 flex flex-wrap gap-2">{actions}</div>
      )}
    </section>
  );
}

// ── 추출 결과 편집 (할 일/일정 만들기) ──

interface EditableItem {
  item: ExtractItem;
  checked: boolean;
}

type TaskItem = Extract<ExtractItem, { type: "task" }>;

/** 마감을 바꾼 새 항목 (빈 값이면 마감과 시각을 뺀다) */
function withDue(t: TaskItem, due: string): TaskItem {
  const next: TaskItem = { type: "task", title: t.title };
  if (t.notes !== undefined) next.notes = t.notes;
  if (t.priority !== undefined) next.priority = t.priority;
  if (due !== "") {
    next.due = due;
    if (t.dueTime !== undefined) next.dueTime = t.dueTime;
  }
  return next;
}

const pad = (n: number) => String(n).padStart(2, "0");

function addHour(wall: string): string {
  const d = new Date(wall);
  d.setHours(d.getHours() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const calendarListSchema = z.object({
  items: z.array(
    z.object({ id: z.string(), name: z.string(), isDefault: z.boolean(), readOnly: z.boolean() }),
  ),
});

/** 고른 항목만 만든다: 할 일은 원본과 연결, 일정은 기본 캘린더에 */
export async function createExtracted(
  items: ExtractItem[],
  source: AiTargetRef,
): Promise<{ tasks: number; events: number }> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let tasks = 0;
  let events = 0;
  let calendarId: string | null = null;
  for (const it of items) {
    if (it.type === "task") {
      await apiRequest("/api/modules/tasks/tasks", {
        method: "POST",
        body: {
          title: it.title,
          notes: it.notes ?? "",
          priority: it.priority ?? 0,
          dueDate: it.due ?? null,
          dueTime: it.due === undefined ? null : (it.dueTime ?? null),
          tz: it.dueTime === undefined ? null : tz,
          links: [{ kind: source.kind, target: source.id }],
        },
      });
      tasks++;
    } else {
      if (calendarId === null) {
        const cals = await apiRequest("/api/modules/calendar/calendars", {
          schema: calendarListSchema,
        });
        const cal = cals.items.find((c) => c.isDefault) ?? cals.items.find((c) => !c.readOnly);
        if (cal === undefined) throw new Error("일정을 저장할 캘린더가 없습니다");
        calendarId = cal.id;
      }
      const allDay = it.allDay === true || it.start.length === 10;
      const start = allDay ? it.start.slice(0, 10) : it.start;
      const end = allDay
        ? (it.end?.slice(0, 10) ?? nextDay(start))
        : it.end !== undefined && it.end.length > 10
          ? it.end
          : addHour(start);
      await apiRequest("/api/modules/calendar/events", {
        method: "POST",
        body: {
          calendarId,
          title: it.title,
          allDay,
          start,
          end,
          tz,
          description: it.notes ?? "",
          location: it.location ?? "",
        },
      });
      events++;
    }
  }
  return { tasks, events };
}

export function ExtractEditor({
  items,
  source,
  onDone,
}: {
  items: ExtractItem[];
  source: AiTargetRef;
  onDone: () => void;
}) {
  const host = useHost();
  const [rows, setRows] = useState<EditableItem[]>(() =>
    items.map((item) => ({ item, checked: true })),
  );
  const [busy, setBusy] = useState(false);
  const [rootRef, narrow] = useNarrow();
  if (items.length === 0)
    return <p className="text-xs text-muted-foreground">할 일이나 일정을 찾지 못했습니다.</p>;
  const set = (i: number, patch: Partial<EditableItem>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const create = async () => {
    setBusy(true);
    try {
      const r = await createExtracted(
        rows.filter((x) => x.checked).map((x) => x.item),
        source,
      );
      host.toast({
        title: "만들었습니다",
        body: [r.tasks > 0 ? `할 일 ${r.tasks}개` : "", r.events > 0 ? `일정 ${r.events}개` : ""]
          .filter((x) => x !== "")
          .join(", "),
        severity: "success",
      });
      onDone();
    } catch (err) {
      host.toast({
        title: "만들지 못했습니다",
        body: err instanceof Error ? err.message : String(err),
        severity: "error",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div ref={rootRef} className="space-y-1.5" data-testid="ai-extract">
      {rows.map((r, i) => (
        <div
          key={i}
          className={cn(
            "flex items-center gap-2",
            // 좁은 화면 (모바일): 마감/시작은 제목 아래 줄로 내린다
            narrow && "flex-wrap rounded-md border bg-background/60 p-2",
          )}
          data-testid="ai-extract-item"
        >
          <Checkbox
            checked={r.checked}
            onCheckedChange={(v) => set(i, { checked: v === true })}
            aria-label={`${r.item.title} 만들기`}
          />
          <Badge variant="outline" className="w-10 justify-center">
            {r.item.type === "task" ? "할 일" : "일정"}
          </Badge>
          <Input
            value={r.item.title}
            aria-label="제목"
            className={cn("h-7 flex-1", narrow && "h-9 min-w-0 text-base")}
            onChange={(e) => set(i, { item: { ...r.item, title: e.target.value } })}
          />
          {r.item.type === "task" ? (
            <Input
              type="date"
              value={r.item.due ?? ""}
              aria-label="마감"
              className={cn("h-7 w-36", narrow && "h-9 w-full text-base")}
              onChange={(e) => {
                if (r.item.type === "task") set(i, { item: withDue(r.item, e.target.value) });
              }}
            />
          ) : (
            <span className={cn("w-36 text-xs text-muted-foreground", narrow && "w-full")}>
              {r.item.start.replace("T", " ")}
            </span>
          )}
        </div>
      ))}
      <div className="flex gap-2 pt-1">
        <Button
          size={narrow ? "lg" : "sm"}
          className={cn(narrow && "touch-target w-full")}
          onClick={() => void create()}
          disabled={busy || rows.every((r) => !r.checked || r.item.title.trim() === "")}
          data-testid="ai-extract-create"
        >
          선택한 항목 만들기
        </Button>
      </div>
    </div>
  );
}
