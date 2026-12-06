import { useHost, type AppProps } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Switch } from "@desk/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PauseIcon, PlusIcon, ZapIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { RULE_TEMPLATES } from "../shared/templates.ts";
import { automationApi } from "./api.ts";
import { errorMessage, formatDate, StatusBadge } from "./common.tsx";
import { draftOf, emptyDraft, RuleEditor, type Draft } from "./RuleEditor.tsx";
import { RunDetailView, RunList } from "./Runs.tsx";

// 자동화 앱 (SPEC 7.20, T12.13): 규칙 목록/편집기, 드라이런, 실행 기록, 전체 일시정지

type Selection = { kind: "rule"; id: string } | { kind: "new"; draft: Draft; key: number } | null;

export default function AutomationApp({ params, windowId }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"rules" | "runs">(
    params["tab"] === "runs" || params["run"] !== undefined ? "runs" : "rules",
  );
  const [sel, setSel] = useState<Selection>(null);
  const [runId, setRunId] = useState<string | null>(params["run"] ?? null);
  const catalog = useQuery({ queryKey: ["automation", "catalog"], queryFn: automationApi.catalog });
  const rules = useQuery({ queryKey: ["automation", "rules"], queryFn: automationApi.rules });
  const runs = useQuery({
    queryKey: ["automation", "runs"],
    queryFn: () => automationApi.runs({ limit: 100 }),
    refetchInterval: 10_000,
  });
  const settings = useQuery({
    queryKey: ["automation", "settings"],
    queryFn: automationApi.settings,
  });
  const paused = settings.data?.values["paused"] === true;

  useEffect(() => {
    host.setWindowTitle(windowId, "자동화");
  }, [host, windowId]);
  // 알림 딥링크로 다시 열리면(같은 창, 새 파라미터) 그 실행을 보여 준다
  const [seenRun, setSeenRun] = useState(params["run"]);
  if (params["run"] !== seenRun) {
    setSeenRun(params["run"]);
    if (params["run"] !== undefined) {
      setTab("runs");
      setRunId(params["run"]);
    }
  }
  useEffect(
    () =>
      host.events.subscribe("automation", "run", () => {
        void qc.invalidateQueries({ queryKey: ["automation"] });
      }),
    [host, qc],
  );

  const pause = useMutation({
    mutationFn: (p: boolean) => automationApi.saveSettings({ ...settings.data?.values, paused: p }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["automation"] }),
    onError: (err) =>
      host.toast({ title: "바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const toggle = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => automationApi.setEnabled(v.id, v.enabled),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["automation"] }),
    onError: (err) =>
      host.toast({ title: "바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const selectedRule =
    sel?.kind === "rule" ? (rules.data?.items.find((r) => r.id === sel.id) ?? null) : null;
  const pending = runs.data?.items.filter((r) => r.status === "waiting_approval").length ?? 0;

  return (
    <div
      className="flex h-full flex-col bg-background text-foreground"
      data-testid="automation-app"
    >
      <header className="flex items-center gap-3 border-b px-3 py-2">
        <ZapIcon className="size-4 text-primary" />
        <Tabs value={tab} onValueChange={(v) => setTab(v === "runs" ? "runs" : "rules")}>
          <TabsList>
            <TabsTrigger value="rules">규칙</TabsTrigger>
            <TabsTrigger value="runs">
              실행 기록
              {pending > 0 && <Badge className="ml-1.5 h-4 px-1 text-[10px]">{pending}</Badge>}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <label className="ml-auto flex items-center gap-2 text-sm" data-testid="pause-switch">
          <PauseIcon className="size-3.5" />
          전체 일시정지
          <Switch checked={paused} onCheckedChange={(c) => pause.mutate(c)} />
        </label>
      </header>
      {paused && (
        <div className="border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300">
          모든 자동화가 멈춰 있습니다. 새 트리거는 실행하지 않습니다.
        </div>
      )}
      {tab === "rules" ? (
        <div className="flex min-h-0 flex-1">
          <aside className="flex w-72 shrink-0 flex-col border-r">
            <div className="flex gap-1 p-2">
              <Button
                size="sm"
                className="flex-1"
                onClick={() => setSel({ kind: "new", draft: emptyDraft(), key: Date.now() })}
              >
                <PlusIcon /> 새 규칙
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" data-testid="template-menu">
                    템플릿
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80">
                  <DropdownMenuLabel>예시 규칙에서 만들기</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {RULE_TEMPLATES.map((t) => (
                    <DropdownMenuItem
                      key={t.id}
                      className="flex flex-col items-start"
                      onSelect={() =>
                        setSel({ kind: "new", draft: draftOf(t.rule), key: Date.now() })
                      }
                    >
                      <span className="font-medium">{t.title}</span>
                      <span className="text-xs text-muted-foreground">{t.description}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <ul className="flex-1 overflow-auto" data-testid="rule-list">
              {(rules.data?.items ?? []).map((r) => (
                <li key={r.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    data-testid="rule-item"
                    onClick={() => setSel({ kind: "rule", id: r.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") setSel({ kind: "rule", id: r.id });
                    }}
                    className={cn(
                      "flex cursor-pointer items-start gap-2 border-b px-3 py-2 text-sm hover:bg-accent",
                      sel?.kind === "rule" && sel.id === r.id && "bg-accent",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <p
                        className={cn(
                          "truncate font-medium",
                          !r.enabled && "text-muted-foreground",
                        )}
                      >
                        {r.name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {catalog.data?.triggers.find((t) => t.id === r.trigger.type)?.name ??
                          r.trigger.type}{" "}
                        · 동작 {r.steps.length}개
                      </p>
                      <p className="flex items-center gap-1 text-xs text-muted-foreground">
                        {r.lastStatus !== null && <StatusBadge status={r.lastStatus} />}
                        {r.lastRunAt !== null ? formatDate(r.lastRunAt) : "실행 기록 없음"}
                      </p>
                    </div>
                    <Switch
                      aria-label={`${r.name} 켜기`}
                      checked={r.enabled}
                      onClick={(e) => e.stopPropagation()}
                      onCheckedChange={(c) => toggle.mutate({ id: r.id, enabled: c })}
                    />
                  </div>
                </li>
              ))}
              {rules.data?.items.length === 0 && (
                <li className="p-4 text-sm text-muted-foreground">
                  규칙이 없습니다. &quot;템플릿&quot;에서 매일 아침 브리핑 같은 예시를 골라 보세요.
                </li>
              )}
            </ul>
          </aside>
          <main className="min-w-0 flex-1 overflow-auto px-4 pt-3">
            {catalog.data === undefined ? (
              <p className="text-sm text-muted-foreground">불러오는 중…</p>
            ) : sel === null ? (
              <p className="pt-10 text-center text-sm text-muted-foreground">
                왼쪽에서 규칙을 고르거나 새로 만드세요.
              </p>
            ) : sel.kind === "new" ? (
              <RuleEditor
                key={sel.key}
                catalog={catalog.data}
                rule={null}
                initial={sel.draft}
                onSaved={(r) => setSel({ kind: "rule", id: r.id })}
                onDeleted={() => setSel(null)}
              />
            ) : selectedRule !== null ? (
              <RuleEditor
                key={`${selectedRule.id}:${selectedRule.updatedAt}`}
                catalog={catalog.data}
                rule={selectedRule}
                initial={draftOf(selectedRule)}
                onSaved={(r) => setSel({ kind: "rule", id: r.id })}
                onDeleted={() => setSel(null)}
              />
            ) : null}
          </main>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className="w-96 shrink-0 overflow-auto border-r">
            <RunList runs={runs.data?.items ?? []} selected={runId} onSelect={setRunId} />
          </aside>
          <main className="min-w-0 flex-1 overflow-auto">
            {runId === null ? (
              <p className="pt-10 text-center text-sm text-muted-foreground">실행을 고르세요.</p>
            ) : (
              <RunDetailView key={runId} id={runId} />
            )}
          </main>
        </div>
      )}
    </div>
  );
}
