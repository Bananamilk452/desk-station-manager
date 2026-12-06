import { apiRequest, useHost } from "@desk/module-sdk/web";
import { settingsResponseSchema, versionUsageSchema } from "@desk/shared";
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
import { Textarea } from "@desk/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HistoryIcon, LinkIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// 파일 기록·공유 (T11.7, T11.11, T11.13, T11.18): 버전 기록 대상/보존 정책/사용량/비우기, 공유 링크 켜기와 허용 대역

const lines = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").join("\n") : "";
const toList = (s: string) =>
  s
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);
const num = (v: unknown, d: number) => (typeof v === "number" ? v : d);

function formatBytes(n: number): string {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 || v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

function useSettings(id: string) {
  return useQuery({
    queryKey: ["settings", id],
    queryFn: () => apiRequest(`/api/settings/${id}`, { schema: settingsResponseSchema }),
  });
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] items-start gap-3 text-sm">
      <div className="pt-1.5">
        <Label>{label}</Label>
        {hint !== undefined && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
}

export function HistorySection() {
  const versions = useSettings("versions");
  const share = useSettings("share");
  const security = useSettings("security");
  return (
    <div className="max-w-3xl space-y-4">
      <SectionHeader
        title="파일 기록·공유"
        description="파일/메모 버전 기록과 로그인 없이 받는 공유 링크를 설정합니다."
      />
      <UsageCard />
      {versions.data !== undefined && (
        <VersionsCard key={JSON.stringify(versions.data.values)} values={versions.data.values} />
      )}
      {share.data !== undefined && security.data !== undefined && (
        <ShareCard
          key={JSON.stringify(share.data.values)}
          values={share.data.values}
          mainAllowlist={toList(lines(security.data.values["ipAllowlist"]))}
        />
      )}
    </div>
  );
}

function UsageCard() {
  const host = useHost();
  const qc = useQueryClient();
  const usage = useQuery({
    queryKey: ["versions", "usage"],
    queryFn: () => apiRequest("/api/versions/usage", { schema: versionUsageSchema }),
  });
  const [confirm, setConfirm] = useState(false);
  const prune = useMutation({
    mutationFn: () =>
      apiRequest("/api/versions/prune", {
        method: "POST",
        schema: z.object({ removed: z.number(), blobs: z.number() }),
      }),
    onSuccess: (r) => {
      host.toast({ title: "정리했습니다", body: `버전 ${r.removed}개`, severity: "success" });
      void qc.invalidateQueries({ queryKey: ["versions"] });
    },
    onError: (err) =>
      host.toast({ title: "정리하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const purge = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest("/api/versions", {
          method: "DELETE",
          schema: z.object({ versions: z.number() }),
        }),
      ),
    onSuccess: (r) => {
      setConfirm(false);
      host.toast({
        title: "버전 저장소를 비웠습니다",
        body: `버전 ${r.versions}개`,
        severity: "success",
      });
      void qc.invalidateQueries({ queryKey: ["versions"] });
    },
    onError: (err) =>
      host.toast({ title: "비우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const u = usage.data;
  return (
    <Card data-testid="versions-usage">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HistoryIcon className="size-4 text-primary" /> 버전 저장소
        </CardTitle>
        <CardDescription>
          파일 볼륨 밖(versions-data 볼륨)에 같은 내용은 한 번만, 압축해 저장합니다. SMB나
          에이전트로는 닿지 않습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {u === undefined ? (
          <p className="text-muted-foreground">불러오는 중…</p>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2 text-center">
              {[
                ["파일", u.paths.toLocaleString()],
                ["버전", u.versions.toLocaleString()],
                ["원본 합계", formatBytes(u.logicalBytes)],
                ["디스크 사용", formatBytes(u.storedBytes)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-md border p-2">
                  <p className="text-lg font-semibold">{v}</p>
                  <p className="text-xs text-muted-foreground">{k}</p>
                </div>
              ))}
            </div>
            {u.maxBytes > 0 && (
              <div className="flex flex-col gap-1">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>전체 용량 상한</span>
                  <span>
                    {formatBytes(u.storedBytes)} / {formatBytes(u.maxBytes)}
                  </span>
                </div>
                <Progress value={Math.min(100, (u.storedBytes / u.maxBytes) * 100)} />
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              삭제된 파일 {u.deletedPaths}개의 버전 보관 중 · 마지막 정리{" "}
              {formatDate(u.lastPrunedAt)}
            </p>
          </>
        )}
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => prune.mutate()} disabled={prune.isPending}>
            지금 정리
          </Button>
          {confirm ? (
            <>
              <Button
                variant="destructive"
                onClick={() => purge.mutate()}
                disabled={purge.isPending}
              >
                정말 모두 지우기 (되돌릴 수 없음)
              </Button>
              <Button variant="ghost" onClick={() => setConfirm(false)}>
                취소
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setConfirm(true)}>
              <Trash2Icon /> 저장소 비우기
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function VersionsCard({ values }: { values: Record<string, unknown> }) {
  const host = useHost();
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(values["enabled"] !== false);
  const [all, setAll] = useState(values["trackAllFiles"] !== false);
  const [maxFileMb, setMaxFileMb] = useState(String(num(values["maxFileMb"], 50)));
  const [exts, setExts] = useState(toList(lines(values["excludeExtensions"])).join(", "));
  const [names, setNames] = useState(toList(lines(values["excludeFolderNames"])).join(", "));
  const [disabled, setDisabled] = useState(lines(values["disabledFolders"]));
  const [baseline, setBaseline] = useState(lines(values["baselineFolders"]));
  const [bundle, setBundle] = useState(String(num(values["noteBundleMinutes"], 10)));
  const [keepAll, setKeepAll] = useState(String(num(values["keepAllHours"], 24)));
  const [hourly, setHourly] = useState(String(num(values["hourlyDays"], 7)));
  const [daily, setDaily] = useState(String(num(values["dailyDays"], 30)));
  const [weekly, setWeekly] = useState(String(num(values["weeklyDays"], 365)));
  const [maxGb, setMaxGb] = useState(String(num(values["maxTotalGb"], 20)));
  const save = useMutation({
    mutationFn: () =>
      apiRequest("/api/settings/versions", {
        method: "PUT",
        body: {
          values: {
            enabled,
            trackAllFiles: all,
            maxFileMb: Number(maxFileMb),
            excludeExtensions: toList(exts).map((e) => e.replace(/^\./, "").toLowerCase()),
            excludeFolderNames: toList(names),
            disabledFolders: toList(disabled),
            baselineFolders: toList(baseline),
            noteBundleMinutes: Number(bundle),
            keepAllHours: Number(keepAll),
            hourlyDays: Number(hourly),
            dailyDays: Number(daily),
            weeklyDays: Number(weekly),
            maxTotalGb: Number(maxGb),
          },
        },
        schema: settingsResponseSchema,
      }),
    onSuccess: () => {
      host.toast({ title: "버전 기록 설정을 저장했습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["settings", "versions"] });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const small = "w-28";
  return (
    <Card data-testid="versions-settings">
      <CardHeader>
        <CardTitle>버전 기록</CardTitle>
        <CardDescription>
          웹 저장, 업로드/덮어쓰기, 에이전트가 쓰기 직전, SMB 등 외부 변경(파일 앱의 변경 감지가
          켜져 있을 때)에 버전을 남깁니다. 복원도 새 버전으로 남습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Field label="버전 기록">
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="버전 기록" />
        </Field>
        <Field label="모든 파일 기록" hint="끄면 메모(.md)만">
          <Switch checked={all} onCheckedChange={setAll} aria-label="모든 파일 기록" />
        </Field>
        <Field label="파일 크기 상한(MB)">
          <Input
            className={small}
            type="number"
            min={1}
            value={maxFileMb}
            onChange={(e) => setMaxFileMb(e.target.value)}
          />
        </Field>
        <Field label="제외 확장자" hint="쉼표로 구분">
          <Input value={exts} onChange={(e) => setExts(e.target.value)} />
        </Field>
        <Field label="제외 폴더 이름" hint="어느 위치든 이 이름의 폴더 아래">
          <Input value={names} onChange={(e) => setNames(e.target.value)} />
        </Field>
        <Field label="기록하지 않는 폴더" hint="한 줄에 하나. 파일 앱 폴더 메뉴에서도 바꿉니다">
          <Textarea
            rows={3}
            className="font-mono text-xs"
            value={disabled}
            onChange={(e) => setDisabled(e.target.value)}
          />
        </Field>
        <Field label="기준 버전 폴더" hint="노트 볼트와 함께, 지금 내용을 처음 버전으로 남길 폴더">
          <Textarea
            rows={2}
            className="font-mono text-xs"
            value={baseline}
            onChange={(e) => setBaseline(e.target.value)}
          />
        </Field>
        <Field label="메모 저장 묶음(분)" hint="이 간격 안의 저장은 한 버전으로">
          <Input
            className={small}
            type="number"
            min={0}
            value={bundle}
            onChange={(e) => setBundle(e.target.value)}
          />
        </Field>
        <Field label="보존 정책" hint="최근 N시간 전부 → 시간당 → 하루 → 주 1개">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Input
              className="w-16"
              type="number"
              value={keepAll}
              onChange={(e) => setKeepAll(e.target.value)}
              aria-label="전부 보관 시간"
            />
            시간 전부, 시간당 1개
            <Input
              className="w-16"
              type="number"
              value={hourly}
              onChange={(e) => setHourly(e.target.value)}
              aria-label="시간당 보관 일수"
            />
            일, 하루 1개
            <Input
              className="w-16"
              type="number"
              value={daily}
              onChange={(e) => setDaily(e.target.value)}
              aria-label="하루 보관 일수"
            />
            일, 주 1개
            <Input
              className="w-20"
              type="number"
              value={weekly}
              onChange={(e) => setWeekly(e.target.value)}
              aria-label="주 보관 일수"
            />
            일
          </div>
        </Field>
        <Field label="전체 용량 상한(GB)" hint="넘으면 오래된 버전부터. 0이면 없음">
          <Input
            className={small}
            type="number"
            min={0}
            value={maxGb}
            onChange={(e) => setMaxGb(e.target.value)}
          />
        </Field>
        <Button className="self-end" onClick={() => save.mutate()} disabled={save.isPending}>
          저장
        </Button>
      </CardContent>
    </Card>
  );
}

const PRIVATE = ["127.", "10.", "192.168.", "169.254.", "::1", "fc", "fd", "fe80"];
function isPrivateEntry(e: string): boolean {
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(e)) return true;
  return PRIVATE.some((p) => e.toLowerCase().startsWith(p));
}

function ShareCard({
  values,
  mainAllowlist,
}: {
  values: Record<string, unknown>;
  mainAllowlist: string[];
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(values["enabled"] === true);
  const [def, setDef] = useState(String(num(values["defaultExpiryDays"], 7)));
  const [max, setMax] = useState(String(num(values["maxExpiryDays"], 30)));
  const [allow, setAllow] = useState(lines(values["ipAllowlist"]));
  const [retention, setRetention] = useState(String(num(values["accessLogRetentionDays"], 90)));
  const list = toList(allow);
  const wider = list.filter((e) => !mainAllowlist.includes(e));
  const internet = list.some((e) => !isPrivateEntry(e));
  const save = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest("/api/settings/share", {
          method: "PUT",
          body: {
            values: {
              enabled,
              defaultExpiryDays: Number(def),
              maxExpiryDays: Number(max),
              ipAllowlist: list,
              accessLogRetentionDays: Number(retention),
            },
          },
          schema: settingsResponseSchema,
        }),
      ),
    onSuccess: () => {
      host.toast({ title: "공유 링크 설정을 저장했습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["settings", "share"] });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <Card data-testid="share-settings">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LinkIcon className="size-4 text-primary" /> 공유 링크
        </CardTitle>
        <CardDescription>
          파일 앱의 메뉴에서 만듭니다. 만료는 항상 있고, 횟수 제한과 비밀번호를 걸 수 있습니다.
          바꾸려면 본인 확인이 필요합니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Field label="공유 링크 사용">
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label="공유 링크 사용"
            data-testid="share-enabled"
          />
        </Field>
        <Field label="기본 만료(일)">
          <Input
            className="w-28"
            type="number"
            min={1}
            value={def}
            onChange={(e) => setDef(e.target.value)}
          />
        </Field>
        <Field label="만료 상한(일)">
          <Input
            className="w-28"
            type="number"
            min={1}
            max={365}
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
        </Field>
        <Field label="공유 경로 허용 대역" hint="한 줄에 하나 (CIDR). /s/* 에만 적용">
          <Textarea
            rows={3}
            className="font-mono text-xs"
            value={allow}
            onChange={(e) => setAllow(e.target.value)}
          />
        </Field>
        {(internet || wider.length > 0) && (
          <Alert
            variant={internet ? "destructive" : "default"}
            data-testid="share-allowlist-warning"
          >
            <TriangleAlertIcon />
            <AlertTitle>
              {internet ? "인터넷에서 받을 수 있습니다" : "메인 허용 대역보다 넓습니다"}
            </AlertTitle>
            <AlertDescription>
              {internet
                ? "공유 링크 주소를 아는 사람은 사설망 밖에서도 파일을 받을 수 있습니다. 만료를 짧게, 필요하면 비밀번호와 횟수 제한을 거세요. 앱 화면과 API는 메인 허용 대역을 그대로 따릅니다."
                : `메인 허용 대역에 없는 항목: ${wider.join(", ")}`}
            </AlertDescription>
          </Alert>
        )}
        <Field label="접근 기록 보관(일)">
          <Input
            className="w-28"
            type="number"
            min={1}
            value={retention}
            onChange={(e) => setRetention(e.target.value)}
          />
        </Field>
        <Button
          className="self-end"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          data-testid="share-save"
        >
          저장
        </Button>
      </CardContent>
    </Card>
  );
}
