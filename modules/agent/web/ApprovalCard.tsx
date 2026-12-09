import { useHost } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCheckIcon, CheckIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { agentApi, errorMessage } from "./api.ts";
import type { AgentApproval } from "./types.ts";

// 승인 카드 (T6.20, T6.21, T6.27): 미리보기(필드/diff/링크)를 보여 주고 승인/거부한다.
// destructive/external은 재인증이 필요하다 — 서버가 REAUTH_REQUIRED를 주면 셸의 본인 확인 창이 뜬다.

export const RISK_LABEL: Record<string, string> = {
  read: "읽기",
  write: "쓰기",
  destructive: "삭제·교체",
  external: "외부 동작",
};

export function DiffView({ text }: { text: string }) {
  const unified = /^--- .*\n\+\+\+ /m.test(text);
  return (
    <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap">
      {text.split("\n").map((line, i) => (
        <div
          // oxlint-disable-next-line react/no-array-index-key
          key={i}
          className={cn(
            unified &&
              line.startsWith("+") &&
              !line.startsWith("+++") &&
              "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
            unified &&
              line.startsWith("-") &&
              !line.startsWith("---") &&
              "bg-red-500/15 text-red-700 dark:text-red-300",
            unified && line.startsWith("@@") && "text-muted-foreground",
          )}
        >
          {line === "" ? " " : line}
        </div>
      ))}
    </pre>
  );
}

export function ApprovalCard({ approval, runId }: { approval: AgentApproval; runId: string }) {
  const host = useHost();
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const pending = approval.status === "pending";
  const decide = useMutation({
    mutationFn: ({ approved, remember }: { approved: boolean; remember?: boolean }) =>
      host.withReauth(() =>
        agentApi.decide(
          approval.id,
          approved,
          approved && approval.userFields.length > 0 ? values : undefined,
          remember,
        ),
      ),
    onSuccess: async () => {
      setError(null);
      await qc.invalidateQueries({ queryKey: ["agent", "run", runId] });
      await qc.invalidateQueries({ queryKey: ["agent", "runs"] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const p = approval.preview;
  return (
    <div
      data-testid="approval-card"
      data-status={approval.status}
      className={cn(
        "rounded-lg border p-3 text-sm",
        pending ? "border-primary/60 bg-primary/5" : "opacity-80",
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {approval.requiresReauth ? (
          <ShieldAlertIcon className="size-4 text-destructive" />
        ) : (
          <ShieldCheckIcon className="size-4 text-primary" />
        )}
        <span className="font-medium">{p.title}</span>
        <Badge variant={approval.risk === "write" ? "secondary" : "destructive"}>
          {RISK_LABEL[approval.risk] ?? approval.risk}
        </Badge>
        <code className="text-xs text-muted-foreground">{approval.toolName}</code>
        {!pending && (
          <Badge variant="outline" className="ml-auto">
            {
              {
                approved: "승인됨",
                rejected: "거부됨",
                expired: "취소됨",
                executed: "실행됨",
                failed: "실행 안 됨",
                pending: "대기",
              }[approval.status]
            }
          </Badge>
        )}
      </div>
      {p.summary !== undefined && <p className="mb-2 text-muted-foreground">{p.summary}</p>}
      {p.fields !== undefined && p.fields.length > 0 && (
        <dl className="mb-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {p.fields.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="break-all">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {p.diff !== undefined && p.diff !== "" && <DiffView text={p.diff} />}
      {p.links !== undefined && p.links.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {p.links.map((l) => (
            <Button
              key={l.uri}
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => openLink(host, l.uri)}
            >
              {l.label}
            </Button>
          ))}
        </div>
      )}
      {pending && approval.userFields.length > 0 && (
        <div className="mt-3 flex flex-col gap-2">
          {approval.userFields.map((f) => (
            <div key={f.name} className="flex flex-col gap-1">
              <Label htmlFor={`uf-${approval.id}-${f.name}`}>{f.label}</Label>
              <Input
                id={`uf-${approval.id}-${f.name}`}
                type={f.secret === true ? "password" : "text"}
                autoComplete="off"
                value={values[f.name] ?? ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
              />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            이 값은 에이전트에게 보이지 않고 저장되지 않습니다.
          </p>
        </div>
      )}
      {pending && (
        <div className="mt-3 flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => decide.mutate({ approved: true })}
            disabled={decide.isPending}
          >
            <CheckIcon />
            승인{approval.requiresReauth ? " (본인 확인)" : ""}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => decide.mutate({ approved: false })}
            disabled={decide.isPending}
          >
            <XIcon />
            거부
          </Button>
          {approval.autoApprovable && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => decide.mutate({ approved: true, remember: true })}
              disabled={decide.isPending}
              title="이 대화에서는 이 도구를 다시 묻지 않고 실행합니다"
              data-testid="approval-remember"
            >
              <CheckCheckIcon />
              이 대화에서 자동 승인
            </Button>
          )}
          {approval.requiresReauth && (
            <span className="text-xs text-muted-foreground">
              되돌리기 어려운 동작이라 본인 확인이 필요합니다
            </span>
          )}
        </div>
      )}
      {error !== null && (
        <p className="mt-2 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function openLink(host: ReturnType<typeof useHost>, uri: string) {
  const url = new URL(uri, "http://local");
  const m = /^\/app\/([a-z][a-z0-9-]{1,31})\/?$/.exec(url.pathname);
  if (m?.[1] === undefined) return;
  host.openApp(m[1], Object.fromEntries(url.searchParams));
}
