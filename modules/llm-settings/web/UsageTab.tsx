import { useHost } from "@desk/module-sdk/web";
import type { LlmOverview, UsageGroup, UsageSummary } from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Progress } from "@desk/ui/components/progress";
import { Switch } from "@desk/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { ToggleGroup, ToggleGroupItem } from "@desk/ui/components/toggle-group";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BanIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import {
  errorMessage,
  formatCost,
  formatCount,
  llmApi,
  OVERVIEW_KEY,
  parseNumber,
  USAGE_KEY,
  type UsageRange,
} from "./api.ts";

// 비용 탭 (T6.13): 기간별 비용/호출/토큰, 추이, 모델/용도/실행별 표, 월 예산과 자동 차단

const RANGE_LABEL: Record<UsageRange, string> = { day: "일", week: "주", month: "월" };

function toRange(v: string): UsageRange | null {
  return v === "day" || v === "week" || v === "month" ? v : null;
}

export function UsageTab({ overview, narrow }: { overview: LlmOverview; narrow: boolean }) {
  const host = useHost();
  const [range, setRange] = useState<UsageRange>("month");
  const usage = useQuery({
    queryKey: [...USAGE_KEY, range],
    queryFn: () => llmApi.usage(range),
  });
  const u = usage.data;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size={narrow ? "default" : "sm"}
          spacing={0}
          value={range}
          onValueChange={(v) => {
            const r = toRange(v);
            if (r !== null) setRange(r);
          }}
          aria-label="기간"
        >
          {(["day", "week", "month"] as const).map((r) => (
            <ToggleGroupItem
              key={r}
              value={r}
              aria-label={`${RANGE_LABEL[r]} 단위`}
              className={cn(narrow && "min-h-11 min-w-14")}
            >
              {RANGE_LABEL[r]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {u !== undefined && (
          <span className="text-xs text-muted-foreground">
            {new Date(u.from).toLocaleString()} ~ {new Date(u.to).toLocaleString()}
          </span>
        )}
      </div>
      {usage.isError && <p className="text-sm text-destructive">{errorMessage(usage.error)}</p>}
      {u !== undefined && (
        <>
          <div className={cn("grid gap-3", !narrow && "sm:grid-cols-3")}>
            <Stat
              label="비용"
              value={formatCost(u.total.cost, u.currency)}
              testId="llm-usage-total"
            />
            <Stat label="호출" value={`${u.total.calls.toLocaleString()}회`} />
            <Stat
              label="토큰 (입력 / 출력)"
              value={`${formatCount(u.total.inputTokens)} / ${formatCount(u.total.outputTokens)}`}
            />
          </div>
          {u.total.unpricedCalls > 0 && (
            <Alert>
              <TriangleAlertIcon />
              <AlertDescription>
                단가 미설정 호출 {u.total.unpricedCalls.toLocaleString()}회는 비용에 포함되지 않음.
                단가 탭에서 단가를 넣으면 이후 호출부터 계산됩니다.
              </AlertDescription>
            </Alert>
          )}
          <Card>
            <CardHeader>
              <CardTitle>추이</CardTitle>
            </CardHeader>
            <CardContent>
              <SeriesChart series={u.series} currency={u.currency} range={range} />
            </CardContent>
          </Card>
          <GroupTable title="모델별" groups={u.byModel} currency={u.currency} narrow={narrow} />
          <GroupTable title="용도별" groups={u.byPurpose} currency={u.currency} narrow={narrow} />
          <GroupTable
            title="실행별"
            groups={u.byRun}
            currency={u.currency}
            narrow={narrow}
            onOpen={(key) => host.openApp("agent", { run: key })}
          />
        </>
      )}
      <BudgetCard
        overview={overview}
        budget={u?.budget}
        currency={u?.currency ?? "USD"}
        narrow={narrow}
      />
    </div>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums" data-testid={testId}>
          {value}
        </CardTitle>
      </CardHeader>
    </Card>
  );
}

function formatTick(t: string, range: UsageRange): string {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return t;
  return range === "day"
    ? d.toLocaleTimeString([], { hour: "2-digit" })
    : d.toLocaleDateString([], { month: "numeric", day: "numeric" });
}

function SeriesChart({
  series,
  currency,
  range,
}: {
  series: UsageSummary["series"];
  currency: string;
  range: UsageRange;
}) {
  if (series.length === 0)
    return <p className="py-6 text-center text-sm text-muted-foreground">기록이 없습니다.</p>;
  const max = Math.max(...series.map((s) => s.cost));
  const byCost = max > 0;
  const peak = byCost ? max : Math.max(1, ...series.map((s) => s.calls));
  const step = Math.max(1, Math.ceil(series.length / 8));
  return (
    <div>
      <div className="flex h-40 items-end gap-px border-b" role="img" aria-label="비용 추이">
        {series.map((s) => {
          const v = byCost ? s.cost : s.calls;
          return (
            <div
              key={s.t}
              className="group relative flex h-full flex-1 items-end"
              title={`${formatTick(s.t, range)} · ${formatCost(s.cost, currency)} · 호출 ${s.calls}회 · 토큰 ${formatCount(s.tokens)}`}
            >
              <div
                className="w-full rounded-t-sm bg-primary/70 group-hover:bg-primary"
                style={{ height: `${Math.max(v > 0 ? 2 : 0, (v / peak) * 100)}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex gap-px text-[10px] text-muted-foreground">
        {series.map((s, i) => (
          <span key={s.t} className="flex-1 truncate text-center">
            {i % step === 0 ? formatTick(s.t, range) : ""}
          </span>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        막대 높이:{" "}
        {byCost ? `비용 (최대 ${formatCost(max, currency)})` : "호출 수 (비용 기록 없음)"}
      </p>
    </div>
  );
}

function GroupTable({
  title,
  groups,
  currency,
  narrow,
  onOpen,
}: {
  title: string;
  groups: UsageGroup[];
  currency: string;
  narrow: boolean;
  onOpen?: (key: string) => void;
}) {
  const costCell = (g: UsageGroup) => (
    <>
      {formatCost(g.cost, currency)}
      {g.unpricedCalls > 0 && (
        <span className="ml-1 text-amber-600" title={`단가 미설정 호출 ${g.unpricedCalls}회`}>
          *
        </span>
      )}
    </>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {narrow ? (
          // 좁은 화면 (모바일): 5열 표 대신 이름 + 요약 한 줄
          <ul className="divide-y">
            {groups.map((g) => {
              const body = (
                <>
                  <span className="flex items-baseline justify-between gap-2">
                    <span
                      className={cn("min-w-0 truncate", onOpen !== undefined && "text-primary")}
                    >
                      {g.label}
                    </span>
                    <span className="shrink-0 tabular-nums">{costCell(g)}</span>
                  </span>
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    호출 {g.calls.toLocaleString()}회 · 입력 {formatCount(g.inputTokens)} · 출력{" "}
                    {formatCount(g.outputTokens)}
                  </span>
                </>
              );
              return (
                <li key={g.key} className="text-sm">
                  {onOpen === undefined ? (
                    <div className="py-2">{body}</div>
                  ) : (
                    <button
                      type="button"
                      className="block min-h-11 w-full py-2 text-left active:bg-muted"
                      onClick={() => onOpen(g.key)}
                    >
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
            {groups.length === 0 && (
              <li className="py-6 text-center text-sm text-muted-foreground">기록이 없습니다.</li>
            )}
          </ul>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>이름</TableHead>
                <TableHead className="text-right">호출</TableHead>
                <TableHead className="text-right">입력 토큰</TableHead>
                <TableHead className="text-right">출력 토큰</TableHead>
                <TableHead className="text-right">비용</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <TableRow key={g.key}>
                  <TableCell className="max-w-72 truncate">
                    {onOpen === undefined ? (
                      g.label
                    ) : (
                      <button
                        type="button"
                        className="text-primary underline-offset-4 hover:underline"
                        onClick={() => onOpen(g.key)}
                      >
                        {g.label}
                      </button>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {g.calls.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(g.inputTokens)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(g.outputTokens)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{costCell(g)}</TableCell>
                </TableRow>
              ))}
              {groups.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                    기록이 없습니다.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function BudgetCard({
  overview,
  budget,
  currency,
  narrow,
}: {
  overview: LlmOverview;
  budget: UsageSummary["budget"] | undefined;
  currency: string;
  narrow: boolean;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const settings = overview.settings;
  const [text, setText] = useState(
    settings.monthlyBudget === null ? "" : String(settings.monthlyBudget),
  );
  const parsed = parseNumber(text);
  const dirty = parsed !== undefined && parsed !== settings.monthlyBudget;

  const save = useMutation({
    mutationFn: (patch: { monthlyBudget?: number | null; blockOnBudget?: boolean }) =>
      llmApi.saveSettings({ ...settings, ...patch }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });
      void qc.invalidateQueries({ queryKey: USAGE_KEY });
      host.toast({ title: "예산 설정을 저장했습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const ratio = budget?.ratio ?? null;
  const percent = ratio === null ? 0 : Math.min(100, ratio * 100);
  const level = ratio === null ? "none" : ratio >= 1 ? "over" : ratio >= 0.8 ? "warn" : "ok";

  return (
    <Card>
      <CardHeader>
        <CardTitle>월 예산</CardTitle>
        <CardDescription>
          이번 달 비용(단가가 있는 호출만)이 예산의 80%와 100%에 이르면 알림을 보냅니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {budget?.blocked === true && (
          <Alert variant="destructive">
            <BanIcon />
            <AlertTitle>예산을 넘어 LLM 호출을 막고 있습니다</AlertTitle>
            <AlertDescription>
              예산을 늘리거나 자동 차단을 끄면 다시 호출할 수 있습니다. 다음 달 1일에 풀립니다.
            </AlertDescription>
          </Alert>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (parsed !== undefined) save.mutate({ monthlyBudget: parsed });
          }}
        >
          <div className={cn("space-y-1.5", narrow ? "min-w-0 flex-1" : "w-48")}>
            <Label htmlFor="llm-budget">월 예산 (USD)</Label>
            <Input
              id="llm-budget"
              inputMode="decimal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="비우면 예산 없음"
              aria-invalid={parsed === undefined}
              className="tabular-nums"
              data-testid="llm-budget-input"
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            className={cn(narrow && "touch-target")}
            disabled={!dirty || save.isPending}
          >
            저장
          </Button>
          <div
            className={cn(
              "flex items-center gap-2",
              narrow ? "min-h-11 basis-full flex-row-reverse justify-between" : "ml-auto pb-1.5",
            )}
          >
            <Switch
              id="llm-budget-block"
              checked={settings.blockOnBudget}
              disabled={save.isPending}
              onCheckedChange={(v) => save.mutate({ blockOnBudget: v })}
            />
            <Label htmlFor="llm-budget-block">100%에서 자동 차단</Label>
          </div>
        </form>
        {parsed === undefined && (
          <p className="text-xs text-destructive">0 이상의 숫자를 넣거나 비워 두세요.</p>
        )}
        {budget !== undefined && budget.monthlyBudget !== null && (
          <div className="space-y-1.5" data-testid="llm-budget-progress" data-level={level}>
            <div className="flex justify-between text-sm">
              <span>
                이번 달 {formatCost(budget.monthCost, currency)} /{" "}
                {formatCost(budget.monthlyBudget, currency)}
              </span>
              <span
                className={cn(
                  "tabular-nums",
                  level === "over" && "text-destructive",
                  level === "warn" && "text-amber-600",
                )}
              >
                {ratio === null ? "-" : `${Math.round(ratio * 100)}%`}
              </span>
            </div>
            <Progress
              value={percent}
              className={cn(
                "h-2",
                level === "over" && "[&>[data-slot=progress-indicator]]:bg-destructive",
                level === "warn" && "[&>[data-slot=progress-indicator]]:bg-amber-500",
              )}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
