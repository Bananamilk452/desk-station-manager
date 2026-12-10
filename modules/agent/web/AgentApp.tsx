import type { AppProps } from "@desk/module-sdk/web";
import { useBackStep, useHost, useNarrow, useRefreshHandler } from "@desk/module-sdk/web";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { BotIcon, PlusIcon, SendIcon, TrashIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agentApi, errorMessage } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { McpPanel } from "./McpPanel.tsx";
import { MemoryPanel } from "./MemoryPanel.tsx";
import { SkillsPanel } from "./SkillsPanel.tsx";
import { agentStreamEventSchema, type AgentRunSummary } from "./types.ts";
import { WebSearchPanel } from "./WebSearchPanel.tsx";

// 에이전트 앱 (T6.27): 대화 목록 + 대화 화면, 스킬/MCP/메모리/도구 탭. 스포트라이트 `?`는 `q` 파라미터로 새 대화를 연다 (T6.28).

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const DOT: Record<AgentRunSummary["status"], string> = {
  queued: "bg-sky-400",
  running: "bg-sky-500 animate-pulse",
  waiting_approval: "bg-amber-500",
  completed: "bg-emerald-500",
  failed: "bg-destructive",
  stopped: "bg-muted-foreground",
};

function NewRun({ onStarted, initial }: { onStarted: (id: string) => void; initial: string }) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["agent", "status"], queryFn: agentApi.status });
  const start = useMutation({
    mutationFn: (t: string) => agentApi.start(t),
    onSuccess: async (r) => {
      setText("");
      await qc.invalidateQueries({ queryKey: ["agent", "runs"] });
      onStarted(r.runId);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const host = useHost();
  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col justify-center gap-4 p-6">
      <div className="flex items-center gap-2 text-lg font-medium">
        <BotIcon className="size-6 text-primary" />
        무엇을 도와드릴까요?
      </div>
      {status.data?.llm === false && (
        <Alert>
          <AlertTitle>에이전트 모델이 설정되지 않았습니다</AlertTitle>
          <AlertDescription>
            LLM 설정에서 provider를 연결하고 &quot;에이전트&quot; 용도 모델을 고르세요.
            <Button
              variant="link"
              className="h-auto p-0"
              onClick={() => host.openApp("llm-settings")}
            >
              LLM 설정 열기
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() !== "") start.mutate(text);
        }}
        className="flex flex-col gap-2"
      >
        <Textarea
          aria-label="에이전트에게 요청"
          autoFocus
          rows={4}
          placeholder="예: 이번 주 회의록을 찾아 요약하고, 팀장님께 보낼 메일 초안을 써 줘 (/mail-writing 처럼 스킬을 지정할 수 있습니다)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (text.trim() !== "") start.mutate(text);
            }
          }}
        />
        <div className="flex items-center gap-2">
          <p className="text-xs text-muted-foreground">
            쓰기/발송/삭제는 승인 카드를 확인해야 실행됩니다. 메일 발송과 삭제는 본인 확인도
            필요합니다.
          </p>
          <Button
            type="submit"
            className="ml-auto"
            disabled={start.isPending || text.trim() === ""}
          >
            <SendIcon />
            시작
          </Button>
        </div>
        {error !== null && <p className="text-sm text-destructive">{error}</p>}
      </form>
    </div>
  );
}

const HANDLED_KEY = "desk.agent.handledQuestions";

function handledQuestions(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HANDLED_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function rememberQuestion(key: string) {
  localStorage.setItem(HANDLED_KEY, JSON.stringify([...handledQuestions(), key].slice(-30)));
}

function ToolsPanel() {
  const tools = useQuery({ queryKey: ["agent", "tools"], queryFn: agentApi.tools });
  return (
    <div className="p-4 text-sm" data-testid="tools-panel">
      <p className="mb-3 text-muted-foreground">
        에이전트가 쓸 수 있는 도구입니다. 읽기는 바로 실행하고, 쓰기는 승인, 삭제·외부 동작은 승인과
        본인 확인을 거칩니다.
      </p>
      <div className="divide-y rounded-md border">
        {(tools.data?.items ?? []).map((t) => (
          <div key={t.name} className="flex items-center gap-2 px-3 py-1.5">
            <code className="w-56 shrink-0 truncate">{t.name}</code>
            <Badge
              variant={
                t.risk === "read" ? "outline" : t.risk === "write" ? "secondary" : "destructive"
              }
            >
              {t.risk}
            </Badge>
            {t.untrusted && <Badge variant="outline">외부 콘텐츠</Badge>}
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={t.description}>
              {t.description}
            </span>
            <span className="text-xs text-muted-foreground">{t.source}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function AgentInner({ params, windowId }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const [rootRef, narrow] = useNarrow();
  const [composing, setComposing] = useState(false);
  // 질문(q)이나 대화(run) 딥링크가 있으면 대화 탭부터 (복원된 창의 tab 파라미터보다 우선)
  const [tab, setTab] = useState(
    params["q"] !== undefined || params["run"] !== undefined ? "chat" : (params["tab"] ?? "chat"),
  );
  const [selected, setSelected] = useState<string | null>(params["run"] ?? null);
  const [initial, setInitial] = useState(() => {
    const q = params["q"];
    return q === undefined || handledQuestions().includes(params["qid"] ?? q) ? "" : q;
  });
  const [deltas, setDeltas] = useState<Record<string, string>>({});
  const runs = useQuery({ queryKey: ["agent", "runs"], queryFn: agentApi.runs });
  const startedFromQ = useRef<string | null>(null);

  // 다른 곳에서 파라미터를 바꿔 다시 열면 따라간다 (알림 딥링크, 스포트라이트 ?)
  const [last, setLast] = useState(params);
  if (params !== last) {
    setLast(params);
    if (params["run"] !== undefined) {
      setSelected(params["run"]);
      setTab("chat");
    }
    if (params["tab"] !== undefined) setTab(params["tab"]);
    if (params["q"] !== undefined) {
      setSelected(null);
      setInitial(params["q"]);
      setTab("chat");
    }
  }

  // 스포트라이트 `?질문`은 바로 시작한다. 창 배치 복원으로 같은 파라미터가 다시 와도 한 번만 시작한다
  useEffect(() => {
    const q = params["q"];
    if (q === undefined || q.trim() === "") return;
    const key = params["qid"] ?? q;
    if (startedFromQ.current === key || handledQuestions().includes(key)) return;
    startedFromQ.current = key;
    rememberQuestion(key);
    void agentApi
      .start(q)
      .then(async (r) => {
        setInitial("");
        setSelected(r.runId);
        setTab("chat");
        await qc.invalidateQueries({ queryKey: ["agent", "runs"] });
      })
      .catch(() => undefined);
  }, [params, qc]);

  useEffect(() => {
    host.setWindowTitle(windowId, "에이전트");
  }, [host, windowId]);

  useEffect(
    () =>
      host.events.subscribe("agent", "stream", (raw) => {
        const e = agentStreamEventSchema.safeParse(raw);
        if (!e.success) return;
        const ev = e.data;
        if (ev.kind === "delta") {
          setDeltas((d) => ({ ...d, [ev.runId]: (d[ev.runId] ?? "") + ev.text }));
          return;
        }
        if (ev.kind === "event" && ev.event.type === "assistant")
          setDeltas((d) => ({ ...d, [ev.runId]: "" }));
        if (ev.kind === "status" && ev.status !== "running")
          setDeltas((d) => ({ ...d, [ev.runId]: "" }));
        void qc.invalidateQueries({ queryKey: ["agent", "run", ev.runId] });
        if (ev.kind === "status") void qc.invalidateQueries({ queryKey: ["agent", "runs"] });
      }),
    [host, qc],
  );

  const remove = useMutation({
    mutationFn: (id: string) => agentApi.remove(id),
    onSuccess: async (_d, id) => {
      if (selected === id) setSelected(null);
      await qc.invalidateQueries({ queryKey: ["agent", "runs"] });
    },
  });

  // 좁은 화면 (T13.6): 대화 목록 → 대화 한 화면씩
  const pane = !narrow ? "all" : selected !== null || composing ? "chat" : "list";
  useBackStep(narrow && tab === "chat" && selected !== null, () => setSelected(null));
  useBackStep(narrow && tab === "chat" && composing && selected === null, () =>
    setComposing(false),
  );
  useRefreshHandler(windowId, () => qc.invalidateQueries({ queryKey: ["agent"] }));

  return (
    <Tabs
      ref={rootRef}
      value={tab}
      onValueChange={setTab}
      className="flex h-full min-h-0 flex-col gap-0"
      data-testid="agent-app"
      data-narrow={narrow}
      data-pane={pane}
    >
      <div className="flex items-center gap-2 overflow-x-auto border-b px-3 py-1.5">
        <TabsList>
          <TabsTrigger value="chat">대화</TabsTrigger>
          <TabsTrigger value="skills">스킬</TabsTrigger>
          <TabsTrigger value="mcp">MCP</TabsTrigger>
          <TabsTrigger value="memory">메모리</TabsTrigger>
          <TabsTrigger value="tools">도구</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="chat" className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "flex w-60 shrink-0 flex-col border-r",
            narrow && "w-full border-r-0 [&_[data-testid=run-item]]:min-h-11",
            narrow && pane !== "list" && "hidden",
          )}
        >
          <div className="p-2">
            <Button
              variant="outline"
              className="w-full justify-start"
              onClick={() => {
                setSelected(null);
                setInitial("");
                setComposing(true);
              }}
            >
              <PlusIcon />새 대화
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
            {(runs.data?.items ?? []).map((r) => (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                data-testid="run-item"
                onClick={() => setSelected(r.id)}
                onKeyDown={(e) => e.key === "Enter" && setSelected(r.id)}
                className={cn(
                  "group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent",
                  selected === r.id && "bg-accent",
                )}
              >
                <span className={cn("size-2 shrink-0 rounded-full", DOT[r.status])} />
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
                {r.pendingApprovals > 0 && (
                  <Badge className="h-4 px-1 text-[10px]">승인 {r.pendingApprovals}</Badge>
                )}
                <button
                  type="button"
                  aria-label="대화 삭제"
                  className={cn(
                    "text-muted-foreground",
                    narrow
                      ? "touch-target flex items-center justify-center"
                      : "hidden group-hover:block",
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    remove.mutate(r.id);
                  }}
                >
                  <TrashIcon className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        </aside>
        <main className={cn("min-w-0 flex-1", narrow && pane !== "chat" && "hidden")}>
          {selected === null ? (
            <NewRun
              key={initial}
              initial={initial}
              onStarted={(id) => {
                setComposing(false);
                setSelected(id);
              }}
            />
          ) : (
            <Chat key={selected} runId={selected} delta={deltas[selected] ?? ""} />
          )}
        </main>
      </TabsContent>
      <TabsContent value="skills" className="min-h-0 flex-1 overflow-y-auto">
        <SkillsPanel />
      </TabsContent>
      <TabsContent value="mcp" className="min-h-0 flex-1 overflow-y-auto">
        <McpPanel />
      </TabsContent>
      <TabsContent value="memory" className="min-h-0 flex-1 overflow-y-auto">
        <MemoryPanel
          onOpenRun={(id) => {
            setSelected(id);
            setTab("chat");
          }}
        />
      </TabsContent>
      <TabsContent value="tools" className="min-h-0 flex-1 overflow-y-auto">
        <WebSearchPanel />
        <ToolsPanel />
      </TabsContent>
    </Tabs>
  );
}

export default function AgentApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <AgentInner {...props} />
    </QueryClientProvider>
  );
}
