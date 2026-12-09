import { useBackStep, useHost, useNarrow, type AppProps } from "@desk/module-sdk/web";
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
import { ChevronLeftIcon, PauseIcon, PlusIcon, ZapIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { RULE_TEMPLATES } from "../shared/templates.ts";
import { automationApi } from "./api.ts";
import { errorMessage, formatDate, StatusBadge } from "./common.tsx";
import { Destinations } from "./Destinations.tsx";
import { draftOf, emptyDraft, RuleEditor, type Draft } from "./RuleEditor.tsx";
import { RunDetailView, RunList } from "./Runs.tsx";

// 자동화 앱 (SPEC 7.20, T12.13): 규칙 목록/편집기, 드라이런, 실행 기록, 전체 일시정지

type Selection = { kind: "rule"; id: string } | { kind: "new"; draft: Draft; key: number } | null;

export default function AutomationApp({ params, windowId }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"rules" | "runs" | "destinations">(
    params["tab"] === "runs" || params["run"] !== undefined
      ? "runs"
      : params["tab"] === "destinations"
        ? "destinations"
        : "rules",
  );
  const [sel, setSel] = useState<Selection>(
    params["rule"] === undefined ? null : { kind: "rule", id: params["rule"] },
  );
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
  // 에이전트가 만든 규칙 링크 (`?rule=<id>`)
  const [seenRule, setSeenRule] = useState(params["rule"]);
  if (params["rule"] !== seenRule) {
    setSeenRule(params["rule"]);
    if (params["rule"] !== undefined) {
      setTab("rules");
      setSel({ kind: "rule", id: params["rule"] });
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

  // 좁은 화면 (모바일): 목록과 편집기/실행 상세를 한 화면씩 보여 주고 뒤로 가기로 목록에 돌아온다
  const [rootRef, narrow] = useNarrow();
  useBackStep(narrow && tab === "rules" && sel !== null, () => setSel(null));
  useBackStep(narrow && tab === "runs" && runId !== null, () => setRunId(null));
  const ruleDetail = narrow && sel !== null;
  const runDetail = narrow && runId !== null;

  return (
    <div
      ref={rootRef}
      className="flex h-full flex-col bg-background text-foreground"
      data-testid="automation-app"
      data-narrow={narrow}
    >
      <header className="flex items-center gap-3 border-b px-3 py-2">
        <ZapIcon className="size-4 shrink-0 text-primary" />
        <Tabs
          value={tab}
          onValueChange={(v) =>
            setTab(v === "runs" ? "runs" : v === "destinations" ? "destinations" : "rules")
          }
        >
          <TabsList>
            <TabsTrigger value="rules">규칙</TabsTrigger>
            <TabsTrigger value="runs">
              실행 기록
              {pending > 0 && <Badge className="ml-1.5 h-4 px-1 text-[10px]">{pending}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="destinations">보낼 곳</TabsTrigger>
          </TabsList>
        </Tabs>
        <label
          className="ml-auto flex shrink-0 items-center gap-2 text-sm"
          data-testid="pause-switch"
        >
          <PauseIcon className="size-3.5" />
          <span className={cn(narrow && "sr-only")}>전체 일시정지</span>
          <Switch checked={paused} onCheckedChange={(c) => pause.mutate(c)} />
        </label>
      </header>
      {paused && (
        <div className="border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300">
          모든 자동화가 멈춰 있습니다. 새 트리거는 실행하지 않습니다.
        </div>
      )}
      {tab === "destinations" ? (
        <Destinations narrow={narrow} />
      ) : tab === "rules" ? (
        <div className="flex min-h-0 flex-1">
          <aside
            className={cn(
              "flex w-72 shrink-0 flex-col border-r",
              narrow && "w-full border-r-0",
              ruleDetail && "hidden",
            )}
          >
            <div className="flex gap-1 p-2">
              <Button
                size="sm"
                className={cn("flex-1", narrow && "touch-target")}
                onClick={() => setSel({ kind: "new", draft: emptyDraft(), key: Date.now() })}
              >
                <PlusIcon /> 새 규칙
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    className={cn(narrow && "touch-target")}
                    data-testid="template-menu"
                  >
                    템플릿
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-1rem)]">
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
            <ul className="min-h-0 flex-1 overflow-auto" data-testid="rule-list">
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
                      narrow && "items-center py-3",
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
          <main
            className={cn(
              "min-w-0 flex-1 overflow-auto px-4 pt-3",
              narrow && "px-3 pt-1",
              narrow && !ruleDetail && "hidden",
            )}
          >
            {ruleDetail && (
              <Button
                variant="ghost"
                size="sm"
                className="touch-target -ml-2"
                onClick={() => setSel(null)}
                data-testid="rule-back"
              >
                <ChevronLeftIcon /> 규칙 목록
              </Button>
            )}
            {catalog.data === undefined ? (
              <p className="text-sm text-muted-foreground">불러오는 중…</p>
            ) : sel === null ? (
              <p className="pt-10 text-center text-sm text-muted-foreground">
                왼쪽에서 규칙을 고르거나 새로 만드세요.
              </p>
            ) : sel.kind === "new" ? (
              <RuleEditor
                key={sel.key}
                narrow={narrow}
                catalog={catalog.data}
                rule={null}
                initial={sel.draft}
                onSaved={(r) => setSel({ kind: "rule", id: r.id })}
                onDeleted={() => setSel(null)}
              />
            ) : selectedRule !== null ? (
              <RuleEditor
                key={`${selectedRule.id}:${selectedRule.updatedAt}`}
                narrow={narrow}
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
          <aside
            className={cn(
              "w-96 shrink-0 overflow-auto border-r",
              narrow && "w-full border-r-0",
              runDetail && "hidden",
            )}
          >
            <RunList
              runs={runs.data?.items ?? []}
              selected={runId}
              onSelect={setRunId}
              narrow={narrow}
            />
          </aside>
          <main className={cn("min-w-0 flex-1 overflow-auto", narrow && !runDetail && "hidden")}>
            {runDetail && (
              <Button
                variant="ghost"
                size="sm"
                className="touch-target ml-1"
                onClick={() => setRunId(null)}
                data-testid="run-back"
              >
                <ChevronLeftIcon /> 실행 기록
              </Button>
            )}
            {runId === null ? (
              <p className="pt-10 text-center text-sm text-muted-foreground">실행을 고르세요.</p>
            ) : (
              <RunDetailView key={runId} id={runId} narrow={narrow} />
            )}
          </main>
        </div>
      )}
    </div>
  );
}
