import { useHost } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Switch } from "@desk/ui/components/switch";
import { Textarea } from "@desk/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, RefreshCwIcon, ShieldCheckIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { agentApi, errorMessage, type McpServerForm } from "./api.ts";
import { RISK_LABEL } from "./ApprovalCard.tsx";
import type { AgentToolRisk, McpServerInfo } from "./types.ts";

// MCP 서버 관리 (T6.42~T6.44). 등록/변경/도구 승인/위험도 조정은 재인증. 도구는 기본 external(승인 + 재인증).

const STATUS: Record<McpServerInfo["status"], string> = {
  unknown: "확인 전",
  ok: "정상",
  pending: "도구 승인 필요",
  changed: "도구가 바뀜",
  error: "오류",
};

function PendingTools({ server }: { server: McpServerInfo }) {
  const current = new Map(server.tools.map((t) => [t.name, JSON.stringify(t)]));
  const pending = server.pending ?? [];
  const names = new Set(pending.map((t) => t.name));
  return (
    <div className="mt-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2 text-xs">
      <p className="mb-1 font-medium">서버가 알려 준 도구 목록 (승인해야 쓸 수 있습니다)</p>
      {pending.map((t) => {
        const was = server.tools.find((x) => x.name === t.name);
        const tag =
          was === undefined
            ? "새 도구"
            : JSON.stringify({ ...was, enabled: undefined, risk: undefined }) !==
                JSON.stringify({ ...t, enabled: undefined, risk: undefined })
              ? "바뀜"
              : null;
        return (
          <div key={t.name} className="py-0.5">
            <code>{t.name}</code> {tag !== null && <Badge variant="outline">{tag}</Badge>}{" "}
            <span className="text-muted-foreground">{t.description.slice(0, 200)}</span>
          </div>
        );
      })}
      {[...current.keys()]
        .filter((n) => !names.has(n))
        .map((n) => (
          <div key={n} className="py-0.5 text-muted-foreground line-through">
            {n} (없어짐)
          </div>
        ))}
    </div>
  );
}

export function McpPanel() {
  const host = useHost();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["agent", "mcp"], queryFn: agentApi.mcp });
  const [form, setForm] = useState({
    name: "",
    slug: "",
    transport: "http" as "http" | "sse" | "stdio",
    url: "",
    headerName: "",
    headerValue: "",
    command: "",
    args: "",
  });
  const toInput = (): McpServerForm => {
    const secret: Record<string, string> = {};
    if (form.headerName.trim() !== "") secret[form.headerName.trim()] = form.headerValue;
    return form.transport === "stdio"
      ? {
          name: form.name,
          slug: form.slug,
          transport: "stdio",
          command: form.command.trim(),
          args: form.args
            .split("\n")
            .map((a) => a.trim())
            .filter((a) => a !== ""),
          env: secret,
        }
      : {
          name: form.name,
          slug: form.slug,
          transport: form.transport,
          url: form.url,
          headers: secret,
        };
  };
  const stdio = form.transport === "stdio";
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = async () => {
    setError(null);
    await qc.invalidateQueries({ queryKey: ["agent", "mcp"] });
  };
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => host.withReauth(fn),
    onSuccess: done,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div className="flex flex-col gap-4 p-4 text-sm" data-testid="mcp-panel">
      <div className="flex items-start gap-2">
        <p className="text-muted-foreground">
          MCP 서버(원격 Streamable HTTP/SSE, 터미널 컨테이너의 stdio)의 도구를 에이전트에 붙입니다.
          도구 이름은 <code>mcp__서버__도구</code>, 결과는 외부 콘텐츠로 다루고 기본으로 모든 호출에
          승인과 본인 확인이 필요합니다. 도구 목록이 바뀌면 바뀐 도구를 끄고 다시 승인받습니다.
        </p>
        <Button size="sm" className="shrink-0" onClick={() => setAdding((a) => !a)}>
          <PlusIcon />
          서버 추가
        </Button>
      </div>
      {adding && (
        <form
          className="grid grid-cols-2 gap-2 rounded-md border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const input = toInput();
            act.mutate(() => agentApi.mcpCreate(input));
            setAdding(false);
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="mcp-name">이름</Label>
            <Input
              id="mcp-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="mcp-slug">slug (도구 이름용)</Label>
            <Input
              id="mcp-slug"
              value={form.slug}
              placeholder="github"
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
            />
          </div>
          <div className="col-span-2 flex flex-col gap-1">
            <Label htmlFor="mcp-transport">방식</Label>
            <Select
              value={form.transport}
              onValueChange={(v) =>
                setForm({
                  ...form,
                  transport: v === "sse" ? "sse" : v === "stdio" ? "stdio" : "http",
                })
              }
            >
              <SelectTrigger id="mcp-transport">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="http">Streamable HTTP</SelectItem>
                <SelectItem value="sse">SSE (레거시)</SelectItem>
                <SelectItem value="stdio">stdio (터미널 컨테이너에서 실행)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {stdio ? (
            <>
              <div className="col-span-2 flex flex-col gap-1">
                <Label htmlFor="mcp-command">명령</Label>
                <Input
                  id="mcp-command"
                  value={form.command}
                  placeholder="npx"
                  onChange={(e) => setForm({ ...form, command: e.target.value })}
                />
              </div>
              <div className="col-span-2 flex flex-col gap-1">
                <Label htmlFor="mcp-args">인자 (한 줄에 하나)</Label>
                <Textarea
                  id="mcp-args"
                  rows={3}
                  value={form.args}
                  placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/home/desk/work"}
                  onChange={(e) => setForm({ ...form, args: e.target.value })}
                />
              </div>
            </>
          ) : (
            <div className="col-span-2 flex flex-col gap-1">
              <Label htmlFor="mcp-url">URL</Label>
              <Input
                id="mcp-url"
                value={form.url}
                placeholder="https://example.com/mcp"
                onChange={(e) => setForm({ ...form, url: e.target.value })}
              />
            </div>
          )}
          <div className="col-span-2 grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="mcp-header-name">
                {stdio ? "환경변수 이름 (선택)" : "헤더 이름 (선택)"}
              </Label>
              <Input
                id="mcp-header-name"
                value={form.headerName}
                placeholder={stdio ? "GITHUB_TOKEN" : "Authorization"}
                onChange={(e) => setForm({ ...form, headerName: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="mcp-header-value">{stdio ? "환경변수 값" : "헤더 값"}</Label>
              <Input
                id="mcp-header-value"
                type="password"
                value={form.headerValue}
                onChange={(e) => setForm({ ...form, headerValue: e.target.value })}
              />
            </div>
          </div>
          <div className="col-span-2 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              취소
            </Button>
            <Button type="submit">추가 (본인 확인)</Button>
          </div>
        </form>
      )}
      {error !== null && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {(list.data?.items ?? []).map((s) => (
        <div key={s.id} className="rounded-md border p-3" data-testid="mcp-server">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{s.name}</span>
            <code className="text-xs text-muted-foreground">{s.slug}</code>
            <Badge
              variant={
                s.status === "ok" ? "secondary" : s.status === "error" ? "destructive" : "default"
              }
            >
              {STATUS[s.status]}
            </Badge>
            <span className="truncate text-xs text-muted-foreground">
              {s.transport === "stdio" ? `stdio: ${[s.command ?? "", ...s.args].join(" ")}` : s.url}
            </span>
            <div className="ml-auto flex items-center gap-2">
              <Switch
                aria-label="서버 켜기"
                checked={s.enabled}
                onCheckedChange={(v) => act.mutate(() => agentApi.mcpEnable(s.id, v))}
              />
              <Button
                size="icon"
                variant="ghost"
                aria-label="다시 연결"
                onClick={() => act.mutate(() => agentApi.mcpRefresh(s.id))}
              >
                <RefreshCwIcon />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label="삭제"
                onClick={() => act.mutate(() => agentApi.mcpDelete(s.id))}
              >
                <TrashIcon />
              </Button>
            </div>
          </div>
          {s.lastError !== null && <p className="mt-1 text-xs text-destructive">{s.lastError}</p>}
          {s.pending !== null && (
            <>
              <PendingTools server={s} />
              <Button
                size="sm"
                className="mt-2"
                onClick={() => act.mutate(() => agentApi.mcpApprove(s.id))}
              >
                <ShieldCheckIcon />
                도구 목록 승인 (본인 확인)
              </Button>
            </>
          )}
          {s.tools.length > 0 && (
            <div className="mt-2 divide-y text-xs">
              {s.tools.map((t) => (
                <div key={t.name} className="flex items-center gap-2 py-1" data-testid="mcp-tool">
                  <code className="min-w-0 flex-1 truncate" title={t.description}>
                    {t.name}
                  </code>
                  <Select
                    value={t.risk}
                    onValueChange={(v) => {
                      const risk =
                        (["read", "write", "destructive", "external"] as const).find(
                          (r) => r === v,
                        ) ?? "external";
                      act.mutate(() =>
                        agentApi.mcpTool(s.id, t.name, t.enabled, risk satisfies AgentToolRisk),
                      );
                    }}
                  >
                    <SelectTrigger className="h-7 w-32" aria-label={`${t.name} 위험도`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["external", "destructive", "write", "read"] as const).map((r) => (
                        <SelectItem key={r} value={r}>
                          {RISK_LABEL[r]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Switch
                    aria-label={`${t.name} 켜기`}
                    checked={t.enabled}
                    onCheckedChange={(v) =>
                      act.mutate(() => agentApi.mcpTool(s.id, t.name, v, t.risk))
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {list.data?.items.length === 0 && !adding && (
        <p className="text-muted-foreground">등록된 MCP 서버가 없습니다.</p>
      )}
      <p className="text-xs text-muted-foreground">
        stdio 서버는 터미널 컨테이너에서 터미널 사용자 권한으로 실행됩니다. 터미널에서 설치한{" "}
        <code>npx</code>/<code>uvx</code> 서버를 그대로 쓸 수 있고, 환경변수 값은 암호화해 두었다가
        실행할 때만 넣습니다.
      </p>
    </div>
  );
}
