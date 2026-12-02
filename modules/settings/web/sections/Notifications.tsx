import { apiRequest, useHost } from "@desk/module-sdk/web";
import {
  notificationChannelSchema,
  notificationPrefsSchema,
  pushSubscriptionListSchema,
} from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Switch } from "@desk/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellOffIcon,
  BellRingIcon,
  CheckCircle2Icon,
  InfoIcon,
  SendIcon,
  SmartphoneIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { useEffect } from "react";
import { errorMessage, formatDate, SectionHeader, shortUserAgent } from "./common.tsx";

// 알림 설정 (T1.52, T1.56, T1.59, T1.60): 이 기기의 Push 상태/구독, 테스트 알림, 카테고리별 on/off·채널

const CHANNEL_LABEL = {
  auto: "자동 (탭 활성 시 토스트, 아니면 Push)",
  toast: "토스트만",
  push: "Push만",
  both: "항상 둘 다",
} as const;

export function NotificationsSection() {
  return (
    <>
      <SectionHeader
        title="알림"
        description="토스트는 앱이 열려 있을 때, Web Push는 탭이 닫혀 있거나 백그라운드일 때 OS 알림으로 옵니다."
      />
      <div className="flex flex-col gap-4">
        <ThisDeviceCard />
        <SubscriptionsCard />
        <PrefsCard />
      </div>
    </>
  );
}

function StatusRow({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      {ok ? (
        <CheckCircle2Icon className="size-4 text-emerald-500" />
      ) : (
        <XCircleIcon className="size-4 text-destructive" />
      )}
      {label}
    </li>
  );
}

function ThisDeviceCard() {
  const host = useHost();
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["push", "state"], queryFn: () => host.push.state() });
  const shown = useQuery({
    queryKey: ["push", "shown"],
    queryFn: () => host.push.shown(),
    refetchInterval: 3000,
  });
  const onError = (title: string) => (err: unknown) =>
    host.toast({ title, body: errorMessage(err), severity: "error" });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["push"] });
  const enable = useMutation({
    mutationFn: () => host.push.enable(),
    onSuccess: refresh,
    onError: onError("Push를 켜지 못했습니다"),
  });
  const disable = useMutation({
    mutationFn: () => host.push.disable(),
    onSuccess: refresh,
    onError: onError("Push를 끄지 못했습니다"),
  });
  const test = useMutation({
    mutationFn: (channel: "push" | "toast" | "both") =>
      apiRequest("/api/notifications/test", { method: "POST", body: { channel } }),
    onSuccess: () => setTimeout(refresh, 1500),
    onError: onError("테스트 알림을 보내지 못했습니다"),
  });

  useEffect(() => {
    const onMessage = () => refresh();
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  });

  const s = state.data;
  return (
    <Card data-testid="push-device-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <SmartphoneIcon className="size-4 text-primary" /> 이 기기
          {s?.subscribed === true ? (
            <Badge>Push 구독 중</Badge>
          ) : (
            <Badge variant="outline">Push 꺼짐</Badge>
          )}
        </CardTitle>
        <CardDescription>브라우저/OS의 Push 지원 상태를 점검합니다.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {s !== undefined && (
          <ul className="grid gap-1.5 sm:grid-cols-2" data-testid="push-checks">
            <StatusRow ok={s.secureContext} label="보안 컨텍스트 (HTTPS 또는 localhost)" />
            <StatusRow ok={s.supported} label="Service Worker + Push API" />
            <StatusRow ok={s.permission === "granted"} label={`알림 권한: ${s.permission}`} />
            <StatusRow ok={s.subscribed} label="이 기기 구독" />
            {s.ios && <StatusRow ok={s.standalone} label="iOS 홈 화면 앱으로 실행 (16.4+ 필요)" />}
          </ul>
        )}
        {s?.reason != null && (
          <Alert>
            <InfoIcon />
            <AlertTitle>안내</AlertTitle>
            <AlertDescription>{s.reason}</AlertDescription>
          </Alert>
        )}
        <Alert>
          <InfoIcon />
          <AlertDescription>
            지원: Chrome/Edge/Firefox(데스크톱·Android), Safari 16+(macOS 13+). iPhone/iPad는 홈
            화면에 추가한 앱에서만 받을 수 있고(iOS 16.4+), Safari는 알림 액션 버튼을 표시하지
            않습니다.
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          {s?.subscribed === true ? (
            <Button variant="outline" onClick={() => disable.mutate()} disabled={disable.isPending}>
              <BellOffIcon /> 이 기기 Push 끄기
            </Button>
          ) : (
            <Button
              onClick={() => enable.mutate()}
              disabled={enable.isPending || s?.supported !== true}
            >
              <BellRingIcon /> 이 기기에서 Push 받기
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => test.mutate("push")}
            disabled={test.isPending}
            data-testid="test-push"
          >
            <SendIcon /> 테스트 Push
          </Button>
          <Button
            variant="secondary"
            onClick={() => test.mutate("toast")}
            disabled={test.isPending}
            data-testid="test-toast"
          >
            <SendIcon /> 테스트 토스트
          </Button>
          <Button variant="secondary" onClick={() => test.mutate("both")} disabled={test.isPending}>
            <SendIcon /> 둘 다
          </Button>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium">이 기기에 표시된 Push 알림</p>
          <ul
            className="flex flex-col gap-1 rounded-md border p-2 text-sm"
            data-testid="shown-notifications"
          >
            {(shown.data ?? []).length === 0 ? (
              <li className="text-muted-foreground">아직 없습니다</li>
            ) : (
              shown.data?.map((n, i) => (
                <li key={`${n.tag}-${i}`} className="flex items-center gap-2">
                  <BellRingIcon className="size-3.5 text-primary" />
                  <span className="font-medium">{n.title}</span>
                  <span className="text-muted-foreground">{n.body}</span>
                </li>
              ))
            )}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

function SubscriptionsCard() {
  const host = useHost();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ["push", "subscriptions"],
    queryFn: () =>
      apiRequest("/api/notifications/push/subscriptions", { schema: pushSubscriptionListSchema }),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/api/notifications/push/subscriptions/${id}`, { method: "DELETE" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["push"] }),
    onError: (err) =>
      host.toast({ title: "구독을 지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Push 구독 기기</CardTitle>
        <CardDescription>만료된 구독(410 응답)은 자동으로 정리됩니다.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>기기</TableHead>
              <TableHead>Push 서비스</TableHead>
              <TableHead>마지막 성공</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(list.data?.items ?? []).map((s) => (
              <TableRow key={s.id}>
                <TableCell>{s.deviceLabel ?? shortUserAgent(s.userAgent)}</TableCell>
                <TableCell className="font-mono text-xs">{s.endpointHost}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {formatDate(s.lastSuccessAt)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="구독 삭제"
                    onClick={() => remove.mutate(s.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {list.data?.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-muted-foreground">
                  구독한 기기가 없습니다
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function PrefsCard() {
  const host = useHost();
  const queryClient = useQueryClient();
  const prefs = useQuery({
    queryKey: ["notification-prefs"],
    queryFn: () => apiRequest("/api/notifications/prefs", { schema: notificationPrefsSchema }),
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["notification-prefs"] });
  const onError = (err: unknown) =>
    host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" });
  const setPref = useMutation({
    mutationFn: (p: { id: string; enabled: boolean; channel: string }) =>
      apiRequest(`/api/notifications/prefs/${p.id}`, {
        method: "PUT",
        body: { enabled: p.enabled, channel: p.channel },
      }),
    onSuccess: refresh,
    onError,
  });
  const setAlwaysBoth = useMutation({
    mutationFn: (alwaysBoth: boolean) =>
      apiRequest("/api/settings/notifications", {
        method: "PUT",
        body: { values: { alwaysBoth } },
      }),
    onSuccess: refresh,
    onError,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>알림 종류</CardTitle>
        <CardDescription>각 앱이 매니페스트에 선언한 알림 카테고리입니다.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
          <span>
            <span className="font-medium">항상 토스트와 Push를 둘 다 보내기</span>
            <span className="block text-xs text-muted-foreground">
              끄면 탭이 활성일 때 토스트만, 아니면 Push만 보냅니다.
            </span>
          </span>
          <Switch
            checked={prefs.data?.alwaysBoth ?? false}
            onCheckedChange={(v) => setAlwaysBoth.mutate(v)}
          />
        </label>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>알림</TableHead>
              <TableHead>앱</TableHead>
              <TableHead>채널</TableHead>
              <TableHead className="text-right">켜기</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(prefs.data?.categories ?? []).map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <span className="font-medium">{c.name}</span>
                  <span className="block font-mono text-[11px] text-muted-foreground">{c.id}</span>
                </TableCell>
                <TableCell className="text-sm">{c.moduleName}</TableCell>
                <TableCell>
                  <Select
                    value={c.channel}
                    onValueChange={(v) =>
                      setPref.mutate({
                        id: c.id,
                        enabled: c.enabled,
                        channel: notificationChannelSchema.parse(v),
                      })
                    }
                  >
                    <SelectTrigger size="sm" className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {notificationChannelSchema.options.map((o) => (
                        <SelectItem key={o} value={o}>
                          {CHANNEL_LABEL[o]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell className="text-right">
                  <Switch
                    checked={c.enabled}
                    onCheckedChange={(v) =>
                      setPref.mutate({ id: c.id, enabled: v, channel: c.channel })
                    }
                    aria-label={`${c.name} 켜기`}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
