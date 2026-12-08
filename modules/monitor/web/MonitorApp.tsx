import {
  apiRequest,
  ApiRequestError,
  useBackStep,
  useHost,
  useNarrow,
  type AppProps,
} from "@desk/module-sdk/web";
import {
  containerListSchema,
  containerLogsSchema,
  monitorOverviewSchema,
  type ContainerInfo,
  type ContainerLogs,
  type MonitorOverview,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Progress } from "@desk/ui/components/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { cn } from "@desk/ui/lib/utils";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, RefreshCwIcon, ScrollTextIcon, XIcon } from "lucide-react";
import { useState } from "react";

// 모니터 앱 (T7.9~T7.12): 개요(호스트/디스크/Docker/LLM 비용/백업/모듈 상태) + 컨테이너(상태, CPU/메모리, 로그 tail)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const TABS = ["overview", "containers"] as const;
type Tab = (typeof TABS)[number];

function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError || err instanceof Error) return err.message;
  return String(err);
}

export function formatBytes(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "-";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function formatUptime(sec: number | null): string {
  if (sec === null) return "-";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d}일 ${h}시간` : h > 0 ? `${h}시간 ${m}분` : `${m}분`;
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

const HEALTH_LABEL: Record<string, string> = { ok: "정상", degraded: "확인 필요", down: "중단" };

export default function MonitorApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Monitor {...props} />
    </QueryClientProvider>
  );
}

function Monitor({ params }: AppProps) {
  const [tab, setTab] = useState<Tab>(TABS.find((t) => t === params["tab"]) ?? "overview");
  const [ref, narrow] = useNarrow();
  return (
    <div
      ref={ref}
      className="flex h-full min-h-0 flex-col"
      data-testid="monitor"
      data-narrow={narrow}
    >
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(TABS.find((t) => t === v) ?? "overview")}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className={cn("flex items-center gap-2 border-b py-2", narrow ? "px-3" : "px-4")}>
          <TabsList>
            <TabsTrigger value="overview">개요</TabsTrigger>
            <TabsTrigger value="containers">컨테이너</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent
          value="overview"
          className={cn("min-h-0 flex-1 overflow-auto", narrow ? "p-3" : "p-4")}
        >
          <Overview narrow={narrow} />
        </TabsContent>
        <TabsContent
          value="containers"
          className={cn("min-h-0 flex-1 overflow-auto", narrow ? "p-3" : "p-4")}
        >
          <Containers narrow={narrow} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Meter({
  label,
  value,
  max,
  text,
}: {
  label: string;
  value: number;
  max: number;
  text: string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between gap-2 text-xs">
        <span className="min-w-0 truncate" title={label}>
          {label}
        </span>
        <span className="shrink-0 text-muted-foreground">{text}</span>
      </div>
      <Progress value={pct} className={pct > 90 ? "[&>*]:bg-destructive" : ""} />
    </div>
  );
}

function Overview({ narrow }: { narrow: boolean }) {
  const q = useQuery({
    queryKey: ["monitor", "overview"],
    queryFn: () => apiRequest("/api/monitor/overview", { schema: monitorOverviewSchema }),
    refetchInterval: 15_000,
  });
  if (q.isError) return <p className="text-sm text-destructive">{errorMessage(q.error)}</p>;
  const d = q.data;
  if (d === undefined) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  return (
    <div
      className={cn("grid grid-cols-1 gap-3", !narrow && "md:grid-cols-2 xl:grid-cols-3")}
      data-testid="monitor-overview"
    >
      <HostCard d={d} />
      <DiskCard d={d} />
      <DockerCard d={d} />
      <LlmCard d={d} />
      <BackupCard d={d} />
      <VersionsCard d={d} />
      <ModulesCard d={d} narrow={narrow} />
    </div>
  );
}

function HostCard({ d }: { d: MonitorOverview }) {
  const h = d.host;
  return (
    <Card data-testid="monitor-host">
      <CardHeader>
        <CardTitle>호스트</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {!h.available ? (
          <p className="text-muted-foreground">
            이 환경에서는 호스트 지표를 읽을 수 없습니다 (/proc 없음)
          </p>
        ) : (
          <>
            <Meter
              label={`CPU (${h.cpus ?? "?"}코어)`}
              value={h.cpuPercent ?? 0}
              max={100}
              text={h.cpuPercent === null ? "-" : `${h.cpuPercent.toFixed(1)}%`}
            />
            {h.memTotal !== null && h.memAvailable !== null && (
              <Meter
                label="메모리"
                value={h.memTotal - h.memAvailable}
                max={h.memTotal}
                text={`${formatBytes(h.memTotal - h.memAvailable)} / ${formatBytes(h.memTotal)}`}
              />
            )}
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>
                부하 {h.load === null ? "-" : h.load.map((l) => l.toFixed(2)).join(" / ")}
              </span>
              <span>가동 {formatUptime(h.uptimeSec)}</span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function DiskCard({ d }: { d: MonitorOverview }) {
  return (
    <Card data-testid="monitor-disk">
      <CardHeader>
        <CardTitle>디스크</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {d.disks.length === 0 && (
          <p className="text-muted-foreground">볼륨 정보를 읽을 수 없습니다</p>
        )}
        {d.disks.map((x) => (
          <Meter
            key={x.path}
            label={`${x.label} (${x.path})`}
            value={x.total - x.free}
            max={x.total}
            text={`${formatBytes(x.total - x.free)} / ${formatBytes(x.total)}`}
          />
        ))}
        {d.docker.volumes !== null && d.docker.volumes.length > 0 && (
          <div className="text-xs">
            <p className="mb-1 font-medium">볼륨별 사용량</p>
            {d.docker.volumes.slice(0, 8).map((v) => (
              <div key={v.name} className="flex justify-between text-muted-foreground">
                <span className="truncate">{v.name}</span>
                <span>{formatBytes(v.size)}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function DockerCard({ d }: { d: MonitorOverview }) {
  const k = d.docker;
  return (
    <Card data-testid="monitor-docker">
      <CardHeader>
        <CardTitle>Docker</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {!k.available ? (
          <p className="text-destructive">{k.error ?? "사용할 수 없습니다"}</p>
        ) : (
          <>
            <div className="text-2xl font-semibold">
              {k.running ?? "?"}{" "}
              <span className="text-sm text-muted-foreground">/ {k.total ?? "?"} 실행 중</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Docker {k.version} · 읽기 전용 프록시 경유
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function LlmCard({ d }: { d: MonitorOverview }) {
  const l = d.llm;
  return (
    <Card data-testid="monitor-llm">
      <CardHeader>
        <CardTitle>LLM 비용 (이번 달)</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <div className="text-2xl font-semibold">{usd.format(l.monthCost)}</div>
        {l.monthlyBudget !== null ? (
          <Meter
            label="월 예산"
            value={l.monthCost}
            max={l.monthlyBudget}
            text={`${Math.round((l.ratio ?? 0) * 100)}% / ${usd.format(l.monthlyBudget)}`}
          />
        ) : (
          <p className="text-xs text-muted-foreground">월 예산 없음</p>
        )}
        <p className="text-xs text-muted-foreground">
          최근 30일 호출 {l.calls30d}회
          {l.unpricedCalls30d > 0 ? ` (단가 미설정 ${l.unpricedCalls30d}회)` : ""}
          {l.blocked ? " · 예산 초과로 차단 중" : ""}
        </p>
      </CardContent>
    </Card>
  );
}

function BackupCard({ d }: { d: MonitorOverview }) {
  const b = d.backup;
  return (
    <Card data-testid="monitor-backup">
      <CardHeader>
        <CardTitle>백업</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <Badge
          variant={
            b.status === "ok" ? "secondary" : b.status === "failed" ? "destructive" : "outline"
          }
        >
          {b.configured ? b.status : "미구성"}
        </Badge>
        <p className="text-xs text-muted-foreground">{b.message}</p>
        {b.lastRunAt !== null && (
          <p className="text-xs">마지막 실행: {new Date(b.lastRunAt).toLocaleString()}</p>
        )}
      </CardContent>
    </Card>
  );
}

/** 버전 저장소 사용량 (T11.12) */
function VersionsCard({ d }: { d: MonitorOverview }) {
  const v = d.versions;
  return (
    <Card data-testid="monitor-versions">
      <CardHeader>
        <CardTitle>버전 저장소</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {v === null ? (
          <p className="text-muted-foreground">사용량을 읽을 수 없습니다</p>
        ) : (
          <>
            <div className="text-2xl font-semibold">
              {formatBytes(v.storedBytes)}
              {!v.enabled && (
                <Badge variant="outline" className="ml-2 align-middle">
                  꺼짐
                </Badge>
              )}
            </div>
            {v.maxBytes > 0 && (
              <Meter
                label="전체 용량 상한"
                value={v.storedBytes}
                max={v.maxBytes}
                text={`${formatBytes(v.storedBytes)} / ${formatBytes(v.maxBytes)}`}
              />
            )}
            <p className="text-xs text-muted-foreground">
              파일 {v.paths.toLocaleString()}개 · 버전 {v.versions.toLocaleString()}개 · 원본 합계{" "}
              {formatBytes(v.logicalBytes)}
            </p>
            {v.lastPrunedAt !== null && (
              <p className="text-xs">마지막 정리: {new Date(v.lastPrunedAt).toLocaleString()}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ModulesCard({ d, narrow }: { d: MonitorOverview; narrow: boolean }) {
  const entries = Object.entries(d.modules).toSorted(([a], [b]) => a.localeCompare(b));
  return (
    <Card
      data-testid="monitor-modules"
      className={narrow ? undefined : "md:col-span-2 xl:col-span-3"}
    >
      <CardHeader>
        <CardTitle>모듈/서비스 상태</CardTitle>
      </CardHeader>
      <CardContent
        className={cn(
          "grid grid-cols-1 gap-x-6 gap-y-1 text-sm",
          !narrow && "md:grid-cols-2 xl:grid-cols-3",
        )}
      >
        {entries.length === 0 && (
          <p className="text-muted-foreground">상태를 알려 준 모듈이 없습니다</p>
        )}
        {entries.map(([id, h]) => (
          <div key={id} className="flex min-w-0 items-center gap-2" data-testid="module-health">
            <Badge
              variant={
                h.status === "ok" ? "secondary" : h.status === "down" ? "destructive" : "default"
              }
            >
              {HEALTH_LABEL[h.status] ?? h.status}
            </Badge>
            <code className="text-xs">{id}</code>
            {h.message !== undefined && (
              <span className="truncate text-xs text-muted-foreground" title={h.message}>
                {h.message}
              </span>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function stateVariant(c: ContainerInfo): "secondary" | "destructive" | "outline" | "default" {
  if (c.state !== "running") return c.state === "exited" ? "outline" : "destructive";
  if (c.health === "unhealthy") return "destructive";
  if (c.health === "starting") return "default";
  return "secondary";
}

// 모듈 수준 함수라 마운트 때 한 번만 불린다 (목록 아래쪽에서 로그를 열어도 처음부터 보이게)
function scrollToTop(el: HTMLElement | null) {
  el?.scrollIntoView({ block: "start" });
}

function Containers({ narrow }: { narrow: boolean }) {
  const host = useHost();
  const q = useQuery({
    queryKey: ["monitor", "containers"],
    queryFn: () => apiRequest("/api/monitor/containers", { schema: containerListSchema }),
    refetchInterval: 10_000,
  });
  const [logs, setLogs] = useState<ContainerLogs | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  // 좁은 화면 (모바일): 로그는 목록 대신 한 화면으로 열고 뒤로 가기로 닫는다
  useBackStep(narrow && logs !== null, () => setLogs(null));
  const openLogs = async (c: ContainerInfo) => {
    setLogError(null);
    try {
      setLogs(
        await host.withReauth(() =>
          apiRequest(`/api/monitor/containers/${c.id}/logs?tail=300`, {
            schema: containerLogsSchema,
          }),
        ),
      );
    } catch (err) {
      setLogError(errorMessage(err));
    }
  };
  if (q.isError) return <p className="text-sm text-destructive">{errorMessage(q.error)}</p>;
  const d = q.data;
  if (d === undefined) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  if (!d.available) return <p className="text-sm text-destructive">{d.error}</p>;
  if (narrow && logs !== null)
    return (
      <div
        ref={scrollToTop}
        className="flex flex-col rounded-md border"
        data-testid="container-logs"
      >
        <div className="flex items-center gap-2 border-b px-1 py-1 text-xs">
          <Button
            size="icon"
            variant="ghost"
            className="touch-target"
            aria-label="컨테이너 목록"
            onClick={() => setLogs(null)}
            data-testid="container-logs-back"
          >
            <ChevronLeftIcon />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{logs.name}</div>
            <div className="text-muted-foreground">
              최근 {logs.lines.length}줄 · 시크릿 값은 가려집니다
            </div>
          </div>
        </div>
        <pre className="bg-[#1d1722] p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-[#f3e8ee]">
          {logs.lines.map((l, i) => (
            <div key={i} className={l.stream === "stderr" ? "text-[#ff9aac]" : undefined}>
              {l.text}
            </div>
          ))}
        </pre>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>컨테이너 {d.items.length}개 · 10초마다 갱신</span>
        <Button
          size="sm"
          variant="ghost"
          className={cn("ml-auto", narrow && "h-11")}
          onClick={() => void q.refetch()}
        >
          <RefreshCwIcon />
          새로고침
        </Button>
      </div>
      {logError !== null && <p className="text-sm text-destructive">{logError}</p>}
      {logs !== null && (
        <div className="rounded-md border" data-testid="container-logs">
          <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs">
            <span className="font-medium">{logs.name}</span>
            <span className="text-muted-foreground">
              최근 {logs.lines.length}줄 · 시크릿 값은 가려집니다
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="ml-auto size-6"
              aria-label="로그 닫기"
              onClick={() => setLogs(null)}
            >
              <XIcon />
            </Button>
          </div>
          <pre className="max-h-96 overflow-auto bg-[#1d1722] p-3 font-mono text-xs leading-relaxed text-[#f3e8ee]">
            {logs.lines.map((l, i) => (
              <div key={i} className={l.stream === "stderr" ? "text-[#ff9aac]" : undefined}>
                {l.text}
              </div>
            ))}
          </pre>
        </div>
      )}
      {narrow ? (
        <ul className="flex flex-col divide-y rounded-md border" data-testid="container-table">
          {d.items.map((c) => (
            <li
              key={c.id}
              className="flex items-start gap-2 p-3 text-sm"
              data-testid="container-row"
              data-service={c.service ?? c.name}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate font-medium">{c.service ?? c.name}</span>
                  <Badge variant={stateVariant(c)} className="shrink-0">
                    {c.state}
                    {c.health !== null ? ` · ${c.health}` : ""}
                  </Badge>
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {c.name} · {c.status}
                </div>
                <div className="text-xs tabular-nums">
                  CPU {c.cpuPercent === null ? "-" : `${c.cpuPercent.toFixed(1)}%`} · 메모리{" "}
                  {formatBytes(c.memUsage)}
                  {c.memLimit !== null && c.memUsage !== null && (
                    <span className="text-muted-foreground"> / {formatBytes(c.memLimit)}</span>
                  )}
                </div>
                <div className="truncate text-xs text-muted-foreground" title={c.image}>
                  {c.image}
                </div>
              </div>
              <Button
                size="icon"
                variant="ghost"
                className="touch-target shrink-0"
                onClick={() => void openLogs(c)}
                aria-label={`${c.service ?? c.name} 로그`}
              >
                <ScrollTextIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <table className="w-full text-sm" data-testid="container-table">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="py-1.5 font-normal">서비스</th>
              <th className="font-normal">상태</th>
              <th className="font-normal">CPU</th>
              <th className="font-normal">메모리</th>
              <th className="font-normal">이미지</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.items.map((c) => (
              <tr
                key={c.id}
                className="border-b last:border-0"
                data-testid="container-row"
                data-service={c.service ?? c.name}
              >
                <td className="py-1.5">
                  <div className="font-medium">{c.service ?? c.name}</div>
                  <div className="text-xs text-muted-foreground">{c.name}</div>
                </td>
                <td>
                  <Badge variant={stateVariant(c)}>
                    {c.state}
                    {c.health !== null ? ` · ${c.health}` : ""}
                  </Badge>
                  <div className="text-xs text-muted-foreground">{c.status}</div>
                </td>
                <td className="tabular-nums">
                  {c.cpuPercent === null ? "-" : `${c.cpuPercent.toFixed(1)}%`}
                </td>
                <td className="tabular-nums">
                  {formatBytes(c.memUsage)}
                  {c.memLimit !== null && c.memUsage !== null && (
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      / {formatBytes(c.memLimit)}
                    </span>
                  )}
                </td>
                <td className="max-w-48 truncate text-xs text-muted-foreground" title={c.image}>
                  {c.image}
                </td>
                <td className="text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void openLogs(c)}
                    aria-label={`${c.service ?? c.name} 로그`}
                  >
                    <ScrollTextIcon />
                    로그
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
