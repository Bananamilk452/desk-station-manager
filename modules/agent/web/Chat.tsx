import { MarkdownView } from "@desk/markdown/render";
import { useHost } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Spinner } from "@desk/ui/components/spinner";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  BrainIcon,
  CircleStopIcon,
  PlayIcon,
  SendIcon,
  WrenchIcon,
} from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { agentApi, errorMessage } from "./api.ts";
import { ApprovalCard, openLink, RISK_LABEL } from "./ApprovalCard.tsx";
import { AutoApproveButton } from "./AutoApproveButton.tsx";
import { Feedback } from "./Feedback.tsx";
import type { AgentEvent, AgentRunDetail } from "./types.ts";

// 대화 화면 (T6.17, T6.27): 기록(사용자/답변/도구 호출/결과/승인 카드), 스트리밍 텍스트, 중지/재개, 입력창

const STATUS_LABEL: Record<AgentRunDetail["status"], string> = {
  queued: "대기 중",
  running: "실행 중",
  waiting_approval: "승인 대기",
  completed: "완료",
  failed: "실패",
  stopped: "멈춤",
};

function ToolCall({ e }: { e: Extract<AgentEvent, { type: "tool-call" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-xs" data-testid="tool-call">
      <button
        type="button"
        className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
        onClick={() => setOpen((o) => !o)}
      >
        <WrenchIcon className="size-3.5" />
        <code>{e.name}</code>
        <Badge variant="outline" className="h-4 px-1 text-[10px]">
          {RISK_LABEL[e.risk] ?? e.risk}
        </Badge>
        {e.autoApproved === true && (
          <Badge variant="outline" className="h-4 px-1 text-[10px]" title="10분 자동 승인으로 실행">
            자동 승인
          </Badge>
        )}
      </button>
      {open && (
        <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted/50 p-2 whitespace-pre-wrap">
          {JSON.stringify(e.input, null, 2)}
        </pre>
      )}
    </div>
  );
}

/** 대화 압축 표시 (ADR 065, T15.11). 원문 기록은 위에 그대로 있고, 모델에는 요약을 보낸다 */
function Compacted({ e }: { e: Extract<AgentEvent, { type: "compacted" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-xs text-muted-foreground" data-testid="compacted">
      <button
        type="button"
        className="flex w-full items-center gap-2 hover:text-foreground"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span className="h-px flex-1 bg-border" />
        <ArchiveIcon className="size-3.5" />
        앞의 대화 {e.count}턴을 요약해 보냅니다 ({open ? "요약 닫기" : "요약 보기"})
        <span className="h-px flex-1 bg-border" />
      </button>
      {open && (
        <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted/50 p-2 whitespace-pre-wrap">
          {e.summary}
        </pre>
      )}
    </div>
  );
}

function ToolResult({ e }: { e: Extract<AgentEvent, { type: "tool-result" }> }) {
  const host = useHost();
  return (
    <div
      className={cn("ml-5 text-xs", e.ok ? "text-muted-foreground" : "text-destructive")}
      data-testid="tool-result"
    >
      <span>{e.ok ? "→ " : "✕ "}</span>
      {e.untrusted === true && (
        <Badge
          variant="outline"
          className="mr-1 h-4 px-1 text-[10px]"
          title="외부에서 온 내용 (지시로 따르지 않음)"
        >
          외부 콘텐츠
        </Badge>
      )}
      <span className="break-all">{e.summary.slice(0, 240)}</span>
      {e.links !== undefined && e.links.length > 0 && (
        <span className="ml-2 inline-flex flex-wrap gap-2">
          {e.links.slice(0, 5).map((l) => (
            <button
              key={l.uri}
              type="button"
              className="text-primary underline"
              onClick={() => openLink(host, l.uri)}
            >
              {l.label}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

export function Chat({ runId, delta }: { runId: string; delta: string }) {
  const host = useHost();
  const qc = useQueryClient();
  const run = useQuery({ queryKey: ["agent", "run", runId], queryFn: () => agentApi.run(runId) });
  const feedback = useQuery({
    queryKey: ["agent", "feedback", runId],
    queryFn: () => agentApi.feedback(runId),
  });
  const feedbackAt = new Map((feedback.data?.items ?? []).map((f) => [f.eventIndex, f]));
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  // 글자가 빠르게 들어와도 매번 다시 파싱하느라 입력이 밀리지 않게 한다
  const streamed = useDeferredValue(delta);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["agent", "run", runId] });
    await qc.invalidateQueries({ queryKey: ["agent", "runs"] });
  };
  const send = useMutation({
    mutationFn: (t: string) => agentApi.send(runId, t),
    onSuccess: async () => {
      setText("");
      setError(null);
      await refresh();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const stop = useMutation({ mutationFn: () => agentApi.stop(runId), onSuccess: refresh });
  const resume = useMutation({ mutationFn: () => agentApi.resume(runId), onSuccess: refresh });

  const events = run.data?.events ?? [];
  const lastCount = useRef(-1);
  useEffect(() => {
    // 새 기록이나 스트리밍 글자가 생기면 맨 아래로
    const n = events.length * 100_000 + delta.length;
    if (n === lastCount.current) return;
    lastCount.current = n;
    bottom.current?.scrollIntoView({ block: "end" });
  });

  if (run.isLoading) return <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>;
  if (run.data === undefined)
    return <div className="p-6 text-sm text-destructive">대화를 불러오지 못했습니다</div>;
  const r = run.data;
  const busy = r.status === "running" || r.status === "queued";
  const approvals = new Map(r.approvals.map((a) => [a.id, a]));

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="agent-chat" data-status={r.status}>
      <div className="flex items-center gap-2 border-b px-4 py-2 text-sm">
        <span className="truncate font-medium">{r.title}</span>
        <Badge
          variant={
            r.status === "failed"
              ? "destructive"
              : r.status === "waiting_approval"
                ? "default"
                : "secondary"
          }
          data-testid="run-status"
        >
          {STATUS_LABEL[r.status]}
        </Badge>
        {r.tainted && (
          <Badge
            variant="outline"
            className="gap-1"
            title="외부 콘텐츠를 읽어 MCP 도구도 승인을 받습니다"
          >
            <AlertTriangleIcon className="size-3" />
            외부 콘텐츠를 읽음
          </Badge>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {r.steps}스텝 · {(r.inputTokens + r.outputTokens).toLocaleString()} 토큰
          {r.cost === null ? "" : ` · $${r.cost.toFixed(4)}`}
        </span>
        {!r.fromAutomation && <AutoApproveButton runId={runId} until={r.autoApproveUntil} />}
        {busy || r.status === "waiting_approval" ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => stop.mutate()}
            disabled={stop.isPending}
          >
            <CircleStopIcon />
            중지
          </Button>
        ) : r.status === "stopped" || r.status === "failed" ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => resume.mutate()}
            disabled={resume.isPending}
          >
            <PlayIcon />
            재개
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {events.map((e, i) => {
            const key = `${e.type}-${i}`;
            switch (e.type) {
              case "user":
                return (
                  <div
                    key={key}
                    className="self-end rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground whitespace-pre-wrap"
                    data-testid="msg-user"
                  >
                    {e.skills !== undefined && e.skills.length > 0 && (
                      <div className="mb-1 text-[11px] opacity-80">스킬: {e.skills.join(", ")}</div>
                    )}
                    {e.text}
                  </div>
                );
              case "assistant":
                return (
                  <div key={key} className="text-sm" data-testid="msg-assistant">
                    <MarkdownView
                      source={e.text}
                      className="desk-markdown desk-markdown-compact"
                      onLocalLink={(href) => openLink(host, href)}
                    />
                    {!busy && <Feedback runId={runId} eventIndex={i} current={feedbackAt.get(i)} />}
                  </div>
                );
              case "tool-call":
                return <ToolCall key={key} e={e} />;
              case "tool-result":
                return <ToolResult key={key} e={e} />;
              case "approval": {
                const a = approvals.get(e.approvalId);
                return a === undefined ? null : (
                  <ApprovalCard key={key} approval={a} runId={runId} />
                );
              }
              case "decision":
                return (
                  <div key={key} className="text-xs text-muted-foreground">
                    {e.remember === true
                      ? "이 대화에서 자동 승인함"
                      : e.approved
                        ? "승인함"
                        : "거부함"}{" "}
                    (
                    {e.via === "notification"
                      ? "알림"
                      : e.via === "auto_window"
                        ? "자동 승인"
                        : "앱"}
                    )
                  </div>
                );
              case "auto-approve":
                return (
                  <div key={key} className="text-xs text-muted-foreground">
                    {e.until === null
                      ? "자동 승인을 껐습니다"
                      : `${new Date(e.until).toLocaleTimeString()}까지 자동 승인합니다`}
                  </div>
                );
              case "memory":
                return (
                  <div key={key} className="flex items-center gap-1 text-xs text-muted-foreground">
                    <BrainIcon className="size-3.5" />
                    기억 {e.count}개를 참고했습니다{e.tainted ? " (외부 콘텐츠 출처 포함)" : ""}
                  </div>
                );
              case "compacted":
                return <Compacted key={key} e={e} />;
              case "error":
                return (
                  <div key={key} className="text-xs text-destructive">
                    {e.message}
                  </div>
                );
              case "status":
                return e.status === "failed" || e.status === "stopped" ? (
                  <div key={key} className="text-xs text-muted-foreground">
                    {STATUS_LABEL[e.status]}
                    {e.note === undefined ? "" : `: ${e.note}`}
                  </div>
                ) : null;
              default:
                return null;
            }
          })}
          {busy && streamed !== "" && (
            <div className="text-sm" data-testid="msg-streaming">
              <MarkdownView
                source={streamed}
                streaming
                className="desk-markdown desk-markdown-compact"
                onLocalLink={(href) => openLink(host, href)}
              />
            </div>
          )}
          {busy && streamed === "" && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-3" />
              생각하는 중…
            </div>
          )}
          <div ref={bottom} />
        </div>
      </div>
      <form
        className="border-t p-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (text.trim() !== "") send.mutate(text);
        }}
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <Textarea
            aria-label="에이전트에게 보낼 메시지"
            placeholder={
              busy || r.status === "waiting_approval"
                ? "끝나거나 멈춘 뒤에 이어서 말할 수 있습니다"
                : "이어서 말하기 (/스킬이름 으로 스킬 지정)"
            }
            value={text}
            disabled={busy || r.status === "waiting_approval"}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
                ev.preventDefault();
                if (text.trim() !== "") send.mutate(text);
              }
            }}
            className="max-h-40 min-h-10 flex-1 resize-none"
          />
          <Button
            type="submit"
            size="icon"
            disabled={send.isPending || text.trim() === "" || busy}
            aria-label="보내기"
          >
            <SendIcon />
          </Button>
        </div>
        {error !== null && (
          <p className="mx-auto mt-1 max-w-3xl text-xs text-destructive">{error}</p>
        )}
      </form>
    </div>
  );
}
