import { useHost } from "@desk/module-sdk/web";
import {
  CONDITION_OP_LABEL,
  CONDITION_OPS,
  CORE_ACTIONS,
  CORE_TRIGGERS,
  type AutomationCatalog,
  type AutomationRule,
  type ConditionOp,
  type DryRunResult,
  type RuleInput,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Checkbox } from "@desk/ui/components/checkbox";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Switch } from "@desk/ui/components/switch";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  FlaskConicalIcon,
  KeyRoundIcon,
  PlayIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { automationApi } from "./api.ts";
import {
  errorMessage,
  expectedMode,
  formatCost,
  formatDate,
  ModeBadge,
  MODULE_LABEL,
  PreviewBox,
  type CatalogAction,
  type CatalogTrigger,
} from "./common.tsx";
import { SchemaForm } from "./SchemaForm.tsx";

// 규칙 편집기 (T12.13): 트리거(설정), 조건, 동작 목록(입력, 무인 실행 정책 표시), 허용 목록, 제한, 드라이런.

type Json = Record<string, unknown>;
export interface Draft {
  name: string;
  description: string;
  enabled: boolean;
  trigger: { type: string; config: Json };
  conditions: Array<{ path: string; op: ConditionOp; value: string }>;
  steps: Array<{
    id: string;
    action: string;
    name?: string;
    when?: string;
    whenOp?: ConditionOp;
    whenValue?: string;
    input: Json;
  }>;
  allowlist: string[];
  limits: {
    maxRunsPerHour: number;
    maxDurationSec: number;
    maxCostPerRun: number | null;
    monthlyBudget: number | null;
  };
  notifyOnFailure: boolean;
}

export function draftOf(r: AutomationRule | RuleInput): Draft {
  return {
    name: r.name,
    description: r.description ?? "",
    enabled: r.enabled ?? true,
    trigger: { type: r.trigger.type, config: { ...r.trigger.config } },
    conditions: (r.conditions ?? []).map((c) => ({ path: c.path, op: c.op, value: c.value ?? "" })),
    steps: r.steps.map((s) => ({
      id: s.id,
      action: s.action,
      ...(s.name === undefined ? {} : { name: s.name }),
      ...(s.when === undefined ? {} : { when: s.when }),
      ...(s.whenOp === undefined ? {} : { whenOp: s.whenOp }),
      ...(s.whenValue === undefined ? {} : { whenValue: s.whenValue }),
      input: { ...s.input },
    })),
    allowlist: [...(r.allowlist ?? [])],
    limits: {
      maxRunsPerHour: r.limits?.maxRunsPerHour ?? 12,
      maxDurationSec: r.limits?.maxDurationSec ?? 300,
      maxCostPerRun: r.limits?.maxCostPerRun ?? null,
      monthlyBudget: r.limits?.monthlyBudget ?? null,
    },
    notifyOnFailure: r.notifyOnFailure ?? true,
  };
}

export const emptyDraft = (): Draft =>
  draftOf({
    name: "새 규칙",
    trigger: { type: CORE_TRIGGERS.manual, config: {} },
    steps: [{ id: "notify", action: CORE_ACTIONS.notify, input: { title: "{{rule.name}} 실행" } }],
  });

function toInput(d: Draft): RuleInput {
  return {
    ...d,
    steps: d.steps.map((s) => {
      const noWhen = s.when === undefined || s.when === "";
      const op = noWhen || s.whenOp === "exists" ? undefined : s.whenOp;
      const valued = op !== undefined && op !== "not_exists";
      return {
        ...s,
        ...(s.name === "" ? { name: undefined } : {}),
        ...(noWhen ? { when: undefined } : {}),
        whenOp: op,
        whenValue: valued ? (s.whenValue ?? "") : undefined,
      };
    }),
  };
}

function nextStepId(d: Draft, action: string): string {
  const base =
    (action.split(".").at(-1) ?? "step").replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "s") ||
    "step";
  let id = base.slice(0, 28);
  for (let i = 2; d.steps.some((s) => s.id === id); i++) id = `${base.slice(0, 26)}_${i}`;
  return id;
}

export function RuleEditor({
  catalog,
  rule,
  initial,
  onSaved,
  onDeleted,
  narrow = false,
}: {
  catalog: AutomationCatalog;
  rule: AutomationRule | null;
  initial: Draft;
  onSaved: (r: AutomationRule) => void;
  onDeleted: () => void;
  narrow?: boolean;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(initial);
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const trigger = catalog.triggers.find((t) => t.id === d.trigger.type) ?? null;
  const actionOf = (id: string) => catalog.actions.find((a) => a.id === id) ?? null;
  const toolRisk = useMemo(() => new Map(catalog.tools.map((t) => [t.name, t.risk])), [catalog]);

  const writeNames = new Set<string>(d.allowlist);
  for (const s of d.steps) {
    const a = actionOf(s.action);
    if (a?.tool != null && a.risk === "write") writeNames.add(a.tool);
    if (s.action === CORE_ACTIONS.agent && Array.isArray(s.input["tools"]))
      for (const t of s.input["tools"])
        if (typeof t === "string" && toolRisk.get(t) === "write") writeNames.add(t);
  }
  const writeTools = [...writeNames].toSorted();

  const save = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        rule === null
          ? automationApi.create(toInput(d))
          : automationApi.update(rule.id, toInput(d)),
      ),
    onSuccess: (r) => {
      host.toast({ title: "저장했습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["automation"] });
      onSaved(r);
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const dryRun = useMutation({
    mutationFn: () => automationApi.dryRun(toInput(d)),
    onSuccess: setDry,
    onError: (err) =>
      host.toast({ title: "미리 실행하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const runNow = useMutation({
    mutationFn: () => automationApi.runNow(rule?.id ?? ""),
    onSuccess: (r) => {
      host.toast(
        r.runId === null
          ? { title: "실행하지 않았습니다", body: r.skipped ?? "", severity: "warning" }
          : { title: "실행을 시작했습니다", severity: "success" },
      );
      void qc.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (err) =>
      host.toast({ title: "실행하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: () => automationApi.remove(rule?.id ?? ""),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["automation"] });
      onDeleted();
    },
  });
  const issue = useMutation({
    mutationFn: () => host.withReauth(() => automationApi.webhookSecret(rule?.id ?? "")),
    onSuccess: (r) => {
      setSecret(r.secret);
      void qc.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (err) =>
      host.toast({ title: "발급하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const patchStep = (i: number, p: Partial<Draft["steps"][number]>) =>
    setD({ ...d, steps: d.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const moveStep = (i: number, delta: number) => {
    const steps = [...d.steps];
    const [s] = steps.splice(i, 1);
    if (s === undefined) return;
    steps.splice(Math.max(0, Math.min(steps.length, i + delta)), 0, s);
    setD({ ...d, steps });
  };
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    host.toast({ title: "복사했습니다", body: text });
  };
  const dryOf = (id: string) => dry?.steps.find((s) => s.id === id) ?? null;
  const cardSize = narrow ? "sm" : "default";

  return (
    <div className="flex flex-col gap-3 pb-6" data-testid="rule-editor">
      <Card size={cardSize}>
        <CardContent className={cn("flex flex-col gap-2 pt-4", narrow && "pt-0")}>
          <div className="flex items-center gap-2">
            <Input
              aria-label="규칙 이름"
              className="h-9 min-w-0 text-base font-medium"
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.target.value })}
            />
            <label className="flex shrink-0 items-center gap-1.5 text-sm">
              <Switch
                checked={d.enabled}
                onCheckedChange={(c) => setD({ ...d, enabled: c })}
                aria-label="켜기"
              />
              켜기
            </label>
          </div>
          <Input
            aria-label="설명"
            className={cn("h-8 text-sm", narrow && "h-9 text-base")}
            placeholder="설명 (선택)"
            value={d.description}
            onChange={(e) => setD({ ...d, description: e.target.value })}
          />
          {rule?.disabledReason != null && (
            <p className="text-xs text-destructive">{rule.disabledReason}</p>
          )}
        </CardContent>
      </Card>

      <Card size={cardSize} data-testid="trigger-card">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">트리거</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Select
            value={d.trigger.type}
            onValueChange={(v) => setD({ ...d, trigger: { type: v, config: {} } })}
          >
            <SelectTrigger className="h-9 w-full" aria-label="트리거 종류">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(groupBy(catalog.triggers)).map(([mod, list]) => (
                <SelectGroup key={mod}>
                  <SelectLabel>{MODULE_LABEL[mod] ?? mod}</SelectLabel>
                  {list.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                      {t.untrusted ? " · 외부 콘텐츠" : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          {trigger?.description != null && (
            <p className="text-xs text-muted-foreground">{trigger.description}</p>
          )}
          {trigger !== null &&
            (trigger.id === CORE_TRIGGERS.schedule ? (
              <ScheduleEditor
                narrow={narrow}
                value={d.trigger.config}
                onChange={(config) => setD({ ...d, trigger: { ...d.trigger, config } })}
              />
            ) : (
              <SchemaForm
                schema={trigger.configSchema}
                value={d.trigger.config}
                idPrefix="trigger"
                narrow={narrow}
                onChange={(config) => setD({ ...d, trigger: { ...d.trigger, config } })}
              />
            ))}
          {rule !== null && rule.nextRuns.length > 0 && d.trigger.type === rule.trigger.type && (
            <p className="text-xs text-muted-foreground" data-testid="next-runs">
              다음 실행: {rule.nextRuns.map((x) => formatDate(x)).join(" · ")}
            </p>
          )}
          {trigger?.id === CORE_TRIGGERS.webhook && (
            <div className="rounded-md border p-2 text-xs" data-testid="webhook-box">
              {rule?.webhook == null ? (
                <p className="text-muted-foreground">저장하면 웹훅 URL이 생깁니다.</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded bg-muted px-1.5 py-1">
                      {rule.webhook.url}
                    </code>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="웹훅 URL 복사"
                      className={cn(narrow && "touch-target")}
                      onClick={() => copy(rule.webhook?.url ?? "")}
                    >
                      <CopyIcon />
                    </Button>
                  </div>
                  <p className="text-muted-foreground">
                    {rule.webhook.auth === "secret"
                      ? "헤더 X-Desk-Webhook-Secret 또는 Authorization: Bearer <시크릿>"
                      : 'X-Desk-Timestamp + X-Desk-Signature: sha256=HMAC(시크릿, "<timestamp>.<본문>") (GitHub X-Hub-Signature-256도 됨)'}
                    {" · "}
                    {rule.webhook.hasSecret ? "시크릿 발급됨" : "시크릿 없음"}
                  </p>
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => issue.mutate()}
                      disabled={issue.isPending}
                    >
                      <KeyRoundIcon /> {rule.webhook.hasSecret ? "시크릿 다시 발급" : "시크릿 발급"}
                    </Button>
                  </div>
                  {secret !== null && (
                    <div className="rounded border border-amber-400/60 bg-amber-500/10 p-1.5">
                      <p className="font-medium">지금만 보여 줍니다. 안전한 곳에 복사하세요.</p>
                      <code className="break-all" data-testid="webhook-secret">
                        {secret}
                      </code>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {trigger !== null && trigger.variables.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-xs">
              <span className="text-muted-foreground">변수:</span>
              {trigger.variables.map((v) => (
                <button
                  key={v.path}
                  type="button"
                  onClick={() => copy(`{{trigger.${v.path}}}`)}
                  className={cn(
                    "rounded bg-muted px-1.5 py-0.5 font-mono break-all hover:bg-accent",
                    narrow && "py-1.5",
                  )}
                  title={v.label}
                >
                  {`trigger.${v.path}`}
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card size={cardSize}>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between text-sm">
            조건{" "}
            <span className="text-xs font-normal text-muted-foreground">모두 맞을 때만 실행</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {d.conditions.map((c, i) => (
            <div
              key={i}
              className={cn(
                "flex items-center gap-2",
                // 좁은 화면 (모바일): 변수 선택은 한 줄 전체, 연산자/값/지우기는 다음 줄
                narrow && "flex-wrap rounded-md border p-2",
              )}
            >
              <Select
                value={c.path}
                onValueChange={(path) =>
                  setD({
                    ...d,
                    conditions: d.conditions.map((x, j) => (j === i ? { ...x, path } : x)),
                  })
                }
              >
                <SelectTrigger
                  className={cn("h-8 w-56", narrow && "w-full data-[size=default]:h-9")}
                >
                  <SelectValue placeholder="변수" />
                </SelectTrigger>
                <SelectContent>
                  {(trigger?.variables ?? []).map((v) => (
                    <SelectItem key={v.path} value={`trigger.${v.path}`}>
                      {v.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={c.op}
                onValueChange={(op) =>
                  setD({
                    ...d,
                    conditions: d.conditions.map((x, j) =>
                      j === i ? { ...x, op: CONDITION_OPS.find((o) => o === op) ?? "contains" } : x,
                    ),
                  })
                }
              >
                <SelectTrigger className={cn("h-8 w-36", narrow && "w-32 data-[size=default]:h-9")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONDITION_OPS.map((o) => (
                    <SelectItem key={o} value={o}>
                      {CONDITION_OP_LABEL[o]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                className={cn("h-8 flex-1", narrow && "h-9 min-w-0 text-base")}
                aria-label="조건 값"
                value={c.value}
                onChange={(e) =>
                  setD({
                    ...d,
                    conditions: d.conditions.map((x, j) =>
                      j === i ? { ...x, value: e.target.value } : x,
                    ),
                  })
                }
              />
              <Button
                size="icon"
                variant="ghost"
                aria-label="조건 지우기"
                className={cn(narrow && "touch-target")}
                onClick={() => setD({ ...d, conditions: d.conditions.filter((_, j) => j !== i) })}
              >
                <Trash2Icon />
              </Button>
            </div>
          ))}
          <div>
            <Button
              size="sm"
              variant="outline"
              disabled={(trigger?.variables.length ?? 0) === 0}
              onClick={() =>
                setD({
                  ...d,
                  conditions: [
                    ...d.conditions,
                    {
                      path: `trigger.${trigger?.variables[0]?.path ?? ""}`,
                      op: "contains",
                      value: "",
                    },
                  ],
                })
              }
            >
              <PlusIcon /> 조건 추가
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-2" data-testid="steps">
        <h3 className="px-1 text-sm font-semibold">동작</h3>
        {d.steps.map((s, i) => {
          const a = actionOf(s.action);
          const dr = dryOf(s.id);
          const mode =
            s.action === CORE_ACTIONS.agent || a === null
              ? a === null
                ? null
                : "auto"
              : expectedMode(a.risk, a.tool, d.allowlist);
          return (
            <Card key={i} size={cardSize} data-testid="step-card" data-step={s.id}>
              <CardContent className={cn("flex flex-col gap-2 pt-4", narrow && "pt-0")}>
                <div className={cn("flex items-center gap-2", narrow && "flex-wrap")}>
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
                    {i + 1}
                  </span>
                  <ActionSelect
                    actions={catalog.actions}
                    value={s.action}
                    // 좁은 화면 (모바일): 번호 옆 한 줄을 모두 쓰고 ID/배지/버튼은 다음 줄로
                    className={cn(narrow && "w-[calc(100%-2rem)] data-[size=default]:h-9")}
                    onChange={(action) => patchStep(i, { action, input: {} })}
                  />
                  <Input
                    aria-label="단계 ID"
                    className={cn("h-8 w-32 font-mono text-xs", narrow && "h-9 w-28")}
                    value={s.id}
                    onChange={(e) => patchStep(i, { id: e.target.value })}
                  />
                  <ModeBadge mode={dr?.mode ?? mode} />
                  {a?.risk != null && (
                    <Badge variant="secondary" className="text-[11px]">
                      {a.risk}
                    </Badge>
                  )}
                  <div className={cn("ml-auto flex", narrow && "[&>button]:touch-target")}>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="위로"
                      onClick={() => moveStep(i, -1)}
                      disabled={i === 0}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="아래로"
                      onClick={() => moveStep(i, 1)}
                      disabled={i === d.steps.length - 1}
                    >
                      <ArrowDownIcon />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="단계 지우기"
                      disabled={d.steps.length === 1}
                      onClick={() => setD({ ...d, steps: d.steps.filter((_, j) => j !== i) })}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
                {a !== null &&
                  (s.action === CORE_ACTIONS.agent ? (
                    <AgentStepEditor
                      catalog={catalog}
                      allowlist={d.allowlist}
                      narrow={narrow}
                      value={s.input}
                      onChange={(input) => patchStep(i, { input })}
                    />
                  ) : (
                    <SchemaForm
                      schema={a.inputSchema}
                      value={s.input}
                      idPrefix={`step-${i}`}
                      narrow={narrow}
                      onChange={(input) => patchStep(i, { input })}
                    />
                  ))}
                <div
                  className={cn(
                    "grid grid-cols-[10rem_1fr] items-center gap-2 text-xs",
                    narrow && "grid-cols-1 gap-1",
                  )}
                >
                  <Label className="text-xs text-muted-foreground">실행 조건 (선택)</Label>
                  <div className={cn("flex items-center gap-2", narrow && "flex-wrap")}>
                    <Input
                      aria-label="실행 조건 변수"
                      className={cn("h-7 min-w-0 flex-1 font-mono text-xs", narrow && "h-9")}
                      placeholder="예: steps.classify.label 또는 steps.extract.events.0"
                      value={s.when ?? ""}
                      onChange={(e) => patchStep(i, { when: e.target.value })}
                    />
                    {(s.when ?? "") !== "" && (
                      <>
                        <Select
                          value={s.whenOp ?? "exists"}
                          onValueChange={(op) =>
                            patchStep(i, {
                              whenOp: CONDITION_OPS.find((o) => o === op) ?? "exists",
                            })
                          }
                        >
                          <SelectTrigger
                            aria-label="실행 조건 비교"
                            size="sm"
                            className={cn("h-7 w-32 text-xs", narrow && "data-[size=sm]:h-9")}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CONDITION_OPS.map((o) => (
                              <SelectItem key={o} value={o}>
                                {CONDITION_OP_LABEL[o]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {s.whenOp !== undefined &&
                          s.whenOp !== "exists" &&
                          s.whenOp !== "not_exists" && (
                            <Input
                              aria-label="실행 조건 값"
                              className={cn("h-7 w-40 text-xs", narrow && "h-9 flex-1")}
                              placeholder="예: 중요"
                              value={s.whenValue ?? ""}
                              onChange={(e) => patchStep(i, { whenValue: e.target.value })}
                            />
                          )}
                      </>
                    )}
                  </div>
                </div>
                {i > 0 && (
                  <p className="text-[11px] break-all text-muted-foreground">
                    앞 단계 결과:{" "}
                    {d.steps
                      .slice(0, i)
                      .map((p) => `{{steps.${p.id}}}`)
                      .join(" ")}
                  </p>
                )}
                {dr !== null && (
                  <div
                    className="rounded-md border border-dashed p-2 text-xs"
                    data-testid="dry-step"
                    data-status={dr.status}
                  >
                    <p>
                      <b>드라이런:</b>{" "}
                      {dr.status === "done"
                        ? "실제로 실행함"
                        : dr.status === "preview"
                          ? "미리보기만 (실행하지 않음)"
                          : dr.status === "skipped"
                            ? "건너뜀"
                            : "실패"}
                      {dr.error !== null && <span className="text-destructive"> — {dr.error}</span>}
                    </p>
                    {dr.summary !== null && (
                      <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-muted-foreground">
                        {dr.summary}
                      </p>
                    )}
                    {dr.preview !== null && <PreviewBox preview={dr.preview} />}
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
        <div>
          <ActionSelect
            actions={catalog.actions}
            value=""
            placeholder="동작 추가…"
            className={cn(narrow && "w-full data-[size=default]:h-10")}
            onChange={(action) =>
              setD({ ...d, steps: [...d.steps, { id: nextStepId(d, action), action, input: {} }] })
            }
          />
        </div>
      </div>

      <Card size={cardSize} data-testid="allowlist-card">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">허용 목록 (승인 없이 실행할 쓰기)</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          <p className="text-xs text-muted-foreground">
            write 도구만 넣을 수 있습니다. 바꾸면 본인 확인을 거칩니다. 목록 밖의 쓰기는
            &quot;제안&quot;으로 승인 알림이 가고, 삭제·발송 같은 destructive/external 동작은 항상
            승인 + 본인 확인이 필요합니다.
          </p>
          {writeTools.length === 0 ? (
            <p className="text-xs text-muted-foreground">이 규칙에는 쓰기 동작이 없습니다.</p>
          ) : (
            <div className="flex flex-wrap gap-3">
              {writeTools.map((t) => (
                <label
                  key={t}
                  className={cn(
                    "flex items-center gap-1.5 font-mono text-xs",
                    narrow && "min-h-11 break-all",
                  )}
                >
                  <Checkbox
                    aria-label={t}
                    checked={d.allowlist.includes(t)}
                    onCheckedChange={(c) =>
                      setD({
                        ...d,
                        allowlist:
                          c === true ? [...d.allowlist, t] : d.allowlist.filter((x) => x !== t),
                      })
                    }
                  />
                  {t}
                </label>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card size={cardSize}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">제한</CardTitle>
        </CardHeader>
        <CardContent
          className={cn("grid grid-cols-2 gap-2 text-xs", narrow && "grid-cols-1 [&_input]:h-9")}
        >
          <NumField
            label="시간당 실행 수"
            value={d.limits.maxRunsPerHour}
            onChange={(v) => setD({ ...d, limits: { ...d.limits, maxRunsPerHour: v ?? 12 } })}
          />
          <NumField
            label="실행 시간 상한 (초)"
            value={d.limits.maxDurationSec}
            onChange={(v) => setD({ ...d, limits: { ...d.limits, maxDurationSec: v ?? 300 } })}
          />
          <NumField
            label="실행 1회 비용 상한 ($)"
            value={d.limits.maxCostPerRun}
            onChange={(v) => setD({ ...d, limits: { ...d.limits, maxCostPerRun: v } })}
          />
          <NumField
            label="월 예산 ($)"
            value={d.limits.monthlyBudget}
            onChange={(v) => setD({ ...d, limits: { ...d.limits, monthlyBudget: v } })}
          />
          <label className={cn("col-span-2 flex items-center gap-2", narrow && "col-span-1 py-1")}>
            <Switch
              checked={d.notifyOnFailure}
              onCheckedChange={(c) => setD({ ...d, notifyOnFailure: c })}
            />
            실패하면 알림 (연속 실패로 꺼질 때는 항상 알림)
          </label>
          {rule !== null && (
            <p className={cn("col-span-2 text-muted-foreground", narrow && "col-span-1")}>
              이번 달 비용 {formatCost(rule.monthCost)} · 마지막 실행 {formatDate(rule.lastRunAt)}
            </p>
          )}
        </CardContent>
      </Card>

      {dry !== null && (
        <Card size={cardSize} data-testid="dry-run-result">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">드라이런 결과</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1 text-xs">
            <p>
              입력:{" "}
              {dry.event.source === "recent"
                ? "최근 실제 이벤트"
                : dry.event.source === "sample"
                  ? "샘플 입력"
                  : "직접 입력"}
              {dry.event.summary !== null && ` (${dry.event.summary})`} · 조건{" "}
              {dry.conditionsMatched ? "맞음" : "맞지 않음"}
              {dry.tainted && " · 외부 콘텐츠"} · LLM 비용 {formatCost(dry.cost)}
            </p>
            {dry.error !== null && <p className="text-destructive">{dry.error}</p>}
            <p className="text-muted-foreground">
              read 동작과 LLM은 실제로 실행했고, 쓰기/알림은 미리보기만 만들었습니다 (저장/발송
              없음).
            </p>
          </CardContent>
        </Card>
      )}

      <div
        className={cn(
          "sticky bottom-0 flex flex-wrap gap-2 border-t bg-background/95 py-2 backdrop-blur",
          // 좁은 화면 (모바일): 버튼을 크게 하고 글자를 줄여 한 줄에 둔다
          narrow && "gap-1.5 [&>button]:touch-target",
        )}
      >
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="rule-save">
          <SaveIcon /> 저장
        </Button>
        <Button
          variant="outline"
          onClick={() => dryRun.mutate()}
          disabled={dryRun.isPending}
          data-testid="rule-dry-run"
        >
          <FlaskConicalIcon />{" "}
          {dryRun.isPending
            ? narrow
              ? "실행 중…"
              : "미리 실행 중…"
            : narrow
              ? "드라이런"
              : "미리 실행 (드라이런)"}
        </Button>
        {rule !== null && rule.trigger.type !== CORE_TRIGGERS.webhook && (
          <Button variant="outline" onClick={() => runNow.mutate()} disabled={runNow.isPending}>
            <PlayIcon /> {narrow ? "실행" : "지금 실행"}
          </Button>
        )}
        {rule !== null && (
          <Button
            variant="ghost"
            className="ml-auto text-destructive"
            aria-label={narrow ? "지우기" : undefined}
            onClick={() => {
              if (window.confirm(`'${rule.name}' 규칙을 지울까요?`)) remove.mutate();
            }}
          >
            <Trash2Icon /> {!narrow && "지우기"}
          </Button>
        )}
      </div>
    </div>
  );
}

function groupBy<T extends { moduleId: string }>(list: T[]): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const x of list) (out[x.moduleId] ??= []).push(x);
  return out;
}

function ActionSelect({
  actions,
  value,
  onChange,
  placeholder,
  className,
}: {
  actions: CatalogAction[];
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={cn("h-8 w-64", className)} aria-label={placeholder ?? "동작"}>
        <SelectValue placeholder={placeholder ?? "동작"} />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(groupBy(actions)).map(([mod, list]) => (
          <SelectGroup key={mod}>
            <SelectLabel>{MODULE_LABEL[mod] ?? mod}</SelectLabel>
            {list.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
                {a.risk !== null && a.risk !== "read" ? ` (${a.risk})` : ""}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

function AgentStepEditor({
  catalog,
  allowlist,
  value,
  onChange,
  narrow,
}: {
  catalog: AutomationCatalog;
  allowlist: string[];
  value: Json;
  onChange: (v: Json) => void;
  narrow: boolean;
}) {
  const [filter, setFilter] = useState("");
  const tools = Array.isArray(value["tools"])
    ? value["tools"].filter((x): x is string => typeof x === "string")
    : [];
  const prompt = typeof value["prompt"] === "string" ? value["prompt"] : "";
  return (
    <div className="flex flex-col gap-2 text-xs">
      <Textarea
        aria-label="에이전트 지시"
        rows={3}
        placeholder="예: {{trigger.mail.subject}} 메일을 읽고 필요한 할 일을 만들어 줘"
        value={prompt}
        onChange={(e) => onChange({ ...value, prompt: e.target.value })}
      />
      <div className={cn("flex items-center gap-2", narrow && "flex-wrap")}>
        <span className="text-muted-foreground">
          도구 범위 ({tools.length === 0 ? "비우면 읽기 도구만" : `${tools.length}개`})
        </span>
        <Input
          className={cn("h-7 w-48", narrow && "h-9 w-full text-base")}
          placeholder="도구 찾기"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div
        className={cn(
          "grid max-h-44 grid-cols-2 gap-1 overflow-auto rounded border p-2",
          narrow && "max-h-64 grid-cols-1",
        )}
      >
        {catalog.tools
          .filter((t) => filter === "" || t.name.includes(filter) || t.description.includes(filter))
          .map((t) => (
            <label
              key={t.name}
              className={cn("flex items-center gap-1.5", narrow && "min-h-10 break-all")}
              title={t.description}
            >
              <Checkbox
                checked={tools.includes(t.name)}
                onCheckedChange={(c) =>
                  onChange({
                    ...value,
                    tools: c === true ? [...tools, t.name] : tools.filter((x) => x !== t.name),
                  })
                }
              />
              <span className="font-mono">{t.name}</span>
              <ModeBadge mode={expectedMode(t.risk, t.name, allowlist)} />
            </label>
          ))}
      </div>
    </div>
  );
}

function NumField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-muted-foreground">{label}</span>
      <Input
        className="h-8"
        inputMode="decimal"
        placeholder="없음"
        value={value === null ? "" : String(value)}
        onChange={(e) => {
          const t = e.target.value.trim();
          onChange(t === "" || Number.isNaN(Number(t)) ? null : Number(t));
        }}
      />
    </label>
  );
}

const DAYS = ["일", "월", "화", "수", "목", "금", "토"];

function ScheduleEditor({
  value,
  onChange,
  narrow,
}: {
  value: Json;
  onChange: (v: Json) => void;
  narrow: boolean;
}) {
  const mode = value["mode"] === "cron" ? "cron" : "simple";
  const frequency = typeof value["frequency"] === "string" ? value["frequency"] : "daily";
  const weekdays = Array.isArray(value["weekdays"])
    ? value["weekdays"].filter((x): x is number => typeof x === "number")
    : [1];
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="schedule-editor">
      <div className={cn("flex flex-wrap items-center gap-2", narrow && "[&_input]:h-9")}>
        <Select value={mode} onValueChange={(m) => onChange({ ...value, mode: m })}>
          <SelectTrigger className="h-8 w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="simple">간단 편집</SelectItem>
            <SelectItem value="cron">cron 식</SelectItem>
          </SelectContent>
        </Select>
        {mode === "simple" ? (
          <>
            <Select value={frequency} onValueChange={(f) => onChange({ ...value, frequency: f })}>
              <SelectTrigger className="h-8 w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">매일</SelectItem>
                <SelectItem value="weekdays">평일</SelectItem>
                <SelectItem value="weekly">매주</SelectItem>
              </SelectContent>
            </Select>
            <Input
              type="time"
              aria-label="시각"
              className="h-8 w-28"
              value={typeof value["time"] === "string" ? value["time"] : "08:00"}
              onChange={(e) => onChange({ ...value, time: e.target.value })}
            />
          </>
        ) : (
          <Input
            aria-label="cron 식"
            className={cn("h-8 w-48 font-mono", narrow && "w-full")}
            placeholder="분 시 일 월 요일 (예: 0 8 * * 1-5)"
            value={typeof value["cron"] === "string" ? value["cron"] : ""}
            onChange={(e) => onChange({ ...value, cron: e.target.value })}
          />
        )}
        <Input
          aria-label="시간대"
          className={cn("h-8 w-40", narrow && "w-full")}
          placeholder="시간대 (비우면 내 시간대)"
          value={typeof value["timezone"] === "string" ? value["timezone"] : ""}
          onChange={(e) => onChange({ ...value, timezone: e.target.value })}
        />
      </div>
      {mode === "simple" && frequency === "weekly" && (
        <div className="flex gap-1">
          {DAYS.map((name, i) => (
            <button
              key={name}
              type="button"
              onClick={() =>
                onChange({
                  ...value,
                  weekdays: weekdays.includes(i)
                    ? weekdays.filter((x) => x !== i)
                    : [...weekdays, i],
                })
              }
              className={cn(
                "size-8 rounded-full border text-xs",
                narrow && "size-9",
                weekdays.includes(i) && "bg-primary text-primary-foreground",
              )}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export type { CatalogTrigger };
