import {
  apiRequest,
  ApiRequestError,
  useBackStep,
  useDeskDropTarget,
  useHost,
  useNarrow,
  type AppProps,
} from "@desk/module-sdk/web";
import {
  isAllowedPhoneAddress,
  kdeconnectStatusSchema,
  type KdeconnectStatus,
  type KdeDevice,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  BatteryChargingIcon,
  BatteryIcon,
  BellIcon,
  ChevronLeftIcon,
  ClipboardIcon,
  ContactIcon,
  CopyIcon,
  FileUpIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  RadioIcon,
  RefreshCwIcon,
  SendIcon,
  SmartphoneIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { KdcNarrowContext, useKdcNarrow } from "./layout.ts";
import { SmsPanel } from "./SmsPanel.tsx";

// 폰 연결 앱 (T8.6~T8.11): 폰 tailnet IP 등록 → 페어링(확인 코드 비교) → 배터리/핑, 알림, 파일 주고받기, 클립보드, 연락처 가져오기

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const BASE = "/api/kdeconnect";
const STATUS_KEY = ["kdeconnect", "status"];

function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError || err instanceof Error) return err.message;
  return String(err);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const PAIR_LABEL: Record<KdeDevice["pairState"], string> = {
  notPaired: "페어링 안 됨",
  requested: "폰의 수락을 기다리는 중",
  requestedByPeer: "폰이 페어링을 요청함",
  paired: "페어링됨",
};

export default function KdeconnectApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Kdeconnect {...props} />
    </QueryClientProvider>
  );
}

function Kdeconnect({ params }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => apiRequest(`${BASE}/status`, { schema: kdeconnectStatusSchema }),
    refetchInterval: 10_000,
  });
  useEffect(() => {
    const refetch = () => void qc.invalidateQueries({ queryKey: STATUS_KEY });
    const offs = ["changed", "notification", "clipboard", "file"].map((t) =>
      host.events.subscribe("kdeconnect", t, refetch),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [host, qc]);
  const [selected, setSelected] = useState<string | null>(params["device"] ?? null);
  // 좁은 화면 (모바일): 기기 목록(상태/주소 포함) → 기기 화면 두 단계. 위젯 링크(?device=)로 열면 바로 기기 화면
  const [rootRef, narrow] = useNarrow();
  const [open, setOpen] = useState(params["device"] !== undefined);

  const s = q.data;
  const device =
    s === undefined
      ? null
      : (s.devices.find((d) => d.id === selected) ??
        s.devices.find((d) => d.paired) ??
        s.devices[0] ??
        null);
  useBackStep(narrow && open && device !== null, () => setOpen(false));

  if (q.isError) return <p className="p-4 text-sm text-destructive">{errorMessage(q.error)}</p>;
  if (s === undefined) return <p className="p-4 text-sm text-muted-foreground">불러오는 중…</p>;
  const pane = !narrow ? "all" : open && device !== null ? "device" : "devices";

  return (
    <KdcNarrowContext.Provider value={narrow}>
      <div
        ref={rootRef}
        className="relative flex h-full min-h-0"
        data-testid="kdeconnect-app"
        data-narrow={narrow}
        data-pane={pane}
      >
        <aside
          className={cn(
            "flex w-80 shrink-0 flex-col gap-3 overflow-auto border-r p-3",
            narrow && "w-full border-r-0",
            narrow && pane !== "devices" && "hidden",
          )}
        >
          <ServiceStatus s={s} />
          <Addresses s={s} />
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">기기</h3>
              <Button
                size="icon-sm"
                variant="ghost"
                className={cn(narrow && "touch-target")}
                aria-label="다시 찾기"
                disabled={!s.reachable}
                onClick={() =>
                  void apiRequest(`${BASE}/refresh`, { method: "POST" })
                    .then(() => qc.invalidateQueries({ queryKey: STATUS_KEY }))
                    .catch((err: unknown) =>
                      host.toast({
                        title: "찾지 못했습니다",
                        body: errorMessage(err),
                        severity: "error",
                      }),
                    )
                }
              >
                <RefreshCwIcon />
              </Button>
            </div>
            {s.devices.length === 0 &&
              (narrow ? (
                <Empty s={s} />
              ) : (
                <p className="text-xs text-muted-foreground">
                  아직 보이는 기기가 없습니다. 폰의 KDE Connect 앱을 켜고 tailnet IP를 등록하세요.
                </p>
              ))}
            {s.devices.map((d) => (
              <button
                key={d.id}
                type="button"
                data-testid="device-card"
                data-device={d.id}
                onClick={() => {
                  setSelected(d.id);
                  setOpen(true);
                }}
                className={cn(
                  "flex items-center gap-3 rounded-lg border p-2 text-left hover:bg-muted/60",
                  narrow && "min-h-14 p-3",
                  device?.id === d.id && !narrow && "border-primary bg-muted/40",
                )}
              >
                <SmartphoneIcon className="size-6 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`size-2 rounded-full ${d.reachable ? "bg-green-500" : "bg-muted-foreground/40"}`}
                      aria-label={d.reachable ? "연결됨" : "연결 안 됨"}
                    />
                    <span className="truncate font-medium">{d.name}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {PAIR_LABEL[d.pairState]}
                    {d.battery !== null &&
                      d.battery.charge >= 0 &&
                      ` · 배터리 ${d.battery.charge}%`}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </aside>
        <main
          className={cn(
            "min-w-0 flex-1 overflow-auto p-4",
            narrow && "p-3",
            narrow && pane !== "device" && "hidden",
          )}
        >
          {device === null ? (
            <Empty s={s} />
          ) : (
            <DeviceView
              key={device.id}
              s={s}
              d={device}
              onBack={narrow ? () => setOpen(false) : undefined}
            />
          )}
        </main>
      </div>
    </KdcNarrowContext.Provider>
  );
}

function ServiceStatus({ s }: { s: KdeconnectStatus }) {
  const label = !s.configured
    ? "구성되지 않음"
    : !s.reachable
      ? "서비스에 연결할 수 없음"
      : !s.daemon
        ? "kdeconnectd 시작 중"
        : "실행 중";
  const ok = s.configured && s.reachable && s.daemon;
  return (
    <Card size="sm" data-testid="kdc-status">
      <CardContent className="flex flex-col gap-1 text-sm">
        <div className="flex items-center gap-2">
          <RadioIcon className="size-4 text-muted-foreground" />
          <span className="font-medium">{s.name ?? "Desk Station"}</span>
          <Badge variant={ok ? "secondary" : "destructive"} className="ml-auto">
            {label}
          </Badge>
        </div>
        {!ok && (
          <p className="text-xs text-muted-foreground">
            {s.error ?? "compose에서 phone 프로필(tailscale + kdeconnect)을 켜야 합니다."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Addresses({ s }: { s: KdeconnectStatus }) {
  const host = useHost();
  const qc = useQueryClient();
  const narrow = useKdcNarrow();
  const [value, setValue] = useState("");
  const save = useMutation({
    mutationFn: (addresses: string[]) =>
      host.withReauth(() =>
        apiRequest(`${BASE}/addresses`, { method: "PUT", body: { addresses } }),
      ),
    onSuccess: () => {
      setValue("");
      void qc.invalidateQueries({ queryKey: STATUS_KEY });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const trimmed = value.trim();
  const valid = trimmed === "" || isAllowedPhoneAddress(trimmed);
  return (
    <div className="flex flex-col gap-2" data-testid="kdc-addresses">
      <Label htmlFor="kdc-address">폰 tailnet IP</Label>
      <div className="flex gap-1.5">
        <Input
          id="kdc-address"
          placeholder="100.x.y.z"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={!valid}
          disabled={!s.reachable}
        />
        <Button
          disabled={trimmed === "" || !valid || save.isPending || !s.reachable}
          onClick={() => save.mutate([...s.addresses, trimmed])}
        >
          추가
        </Button>
      </div>
      {!valid && (
        <p className="text-xs text-destructive">tailnet(100.64.0.0/10) 또는 사설망 IP만 됩니다</p>
      )}
      {s.addresses.map((a) => (
        <div key={a} className="flex items-center gap-2 text-sm" data-testid="kdc-address">
          <code className="flex-1">{a}</code>
          <Button
            size={narrow ? "icon" : "icon-xs"}
            variant="ghost"
            className={cn(narrow && "touch-target")}
            aria-label={`${a} 지우기`}
            onClick={() => save.mutate(s.addresses.filter((x) => x !== a))}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        Tailscale은 폰 연결 전용입니다. 브로드캐스트 탐색이 안 되므로 폰의 tailnet IP를 직접
        적습니다.
      </p>
    </div>
  );
}

function Empty({ s }: { s: KdeconnectStatus }) {
  const narrow = useKdcNarrow();
  return (
    <div
      className={cn(
        "mx-auto flex max-w-md flex-col items-center gap-3 pt-12 text-center text-sm text-muted-foreground",
        narrow && "pt-4",
      )}
    >
      <SmartphoneIcon className="size-12" />
      <p>연결할 폰이 없습니다.</p>
      <ol className={cn("list-decimal space-y-1 text-left", narrow && "pl-5")}>
        <li>폰에 Tailscale과 KDE Connect를 설치하고 같은 tailnet에 로그인합니다.</li>
        <li>{narrow ? "위" : "왼쪽"}에 폰의 tailnet IP(100.x.y.z)를 추가합니다.</li>
        <li>기기가 보이면 페어링을 요청하고 양쪽 확인 코드가 같은지 봅니다.</li>
      </ol>
      {s.selfId !== null && <p className="text-xs">이 서버 기기 ID: {s.selfId}</p>}
    </div>
  );
}

function usePost() {
  const host = useHost();
  const qc = useQueryClient();
  return async (path: string, opts: { body?: unknown; reauth?: boolean; done?: string } = {}) => {
    try {
      const run = () =>
        apiRequest(`${BASE}${path}`, {
          method: "POST",
          body: opts.body ?? {},
        });
      await (opts.reauth === true ? host.withReauth(run) : run());
      if (opts.done !== undefined) host.toast({ title: opts.done, severity: "success" });
      await qc.invalidateQueries({ queryKey: STATUS_KEY });
      return true;
    } catch (err) {
      host.toast({ title: "실패했습니다", body: errorMessage(err), severity: "error" });
      return false;
    }
  };
}

function DeviceView({
  s,
  d,
  onBack,
}: {
  s: KdeconnectStatus;
  d: KdeDevice;
  onBack?: (() => void) | undefined;
}) {
  const post = usePost();
  const dev = `/devices/${encodeURIComponent(d.id)}`;
  const charging = d.battery?.charging === true;
  return (
    <div
      className={cn("flex flex-col gap-4", onBack !== undefined && "gap-3")}
      data-testid="device-view"
      data-device={d.id}
    >
      <div className="flex flex-wrap items-center gap-3">
        {onBack !== undefined && (
          <Button
            size="icon"
            variant="ghost"
            className="-ml-1 touch-target"
            aria-label="기기 목록"
            data-testid="kdc-back"
            onClick={onBack}
          >
            <ChevronLeftIcon />
          </Button>
        )}
        <SmartphoneIcon
          className={cn("size-8 text-muted-foreground", onBack !== undefined && "hidden")}
        />
        <div className={cn("min-w-0", onBack !== undefined && "flex-1")}>
          <h2 className="text-lg font-semibold">{d.name}</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge variant={d.paired ? "secondary" : "outline"} data-testid="pair-state">
              {PAIR_LABEL[d.pairState]}
            </Badge>
            <span>{d.reachable ? "연결됨" : "연결 안 됨"}</span>
            {d.battery !== null && d.battery.charge >= 0 && (
              <span className="flex items-center gap-1" data-testid="battery">
                {charging ? (
                  <BatteryChargingIcon className="size-4" />
                ) : (
                  <BatteryIcon className="size-4" />
                )}
                {d.battery.charge}%{charging && " (충전 중)"}
              </span>
            )}
          </div>
        </div>
        <div
          className={cn(
            "ml-auto flex flex-wrap gap-2",
            onBack !== undefined && "ml-0 w-full empty:hidden",
          )}
        >
          {d.pairState === "notPaired" && (
            <Button
              disabled={!d.reachable}
              onClick={() => void post(`${dev}/pair`, { reauth: true })}
            >
              페어링 요청 (본인 확인)
            </Button>
          )}
          {d.pairState === "requestedByPeer" && (
            <>
              <Button
                onClick={() => void post(`${dev}/accept`, { reauth: true, done: "페어링했습니다" })}
              >
                수락 (본인 확인)
              </Button>
              <Button variant="outline" onClick={() => void post(`${dev}/reject`)}>
                거절
              </Button>
            </>
          )}
          {d.pairState === "requested" && (
            <Button variant="outline" onClick={() => void post(`${dev}/reject`)}>
              요청 취소
            </Button>
          )}
          {d.paired && (
            <>
              <Button
                variant="outline"
                disabled={!d.reachable}
                onClick={() => void post(`${dev}/ping`, { done: "핑을 보냈습니다" })}
              >
                핑
              </Button>
              <Button
                variant="ghost"
                onClick={() => void post(`${dev}/unpair`, { done: "페어링을 해제했습니다" })}
              >
                페어링 해제
              </Button>
            </>
          )}
        </div>
      </div>
      {d.verificationKey !== null && d.pairState !== "paired" && (
        <Card size="sm">
          <CardContent className="text-sm">
            폰 화면의 확인 코드가{" "}
            <code
              className="rounded bg-muted px-1.5 py-0.5 text-base font-semibold"
              data-testid="verification-key"
            >
              {d.verificationKey}
            </code>{" "}
            와 같은지 확인하세요. 다르면 거절합니다.
          </CardContent>
        </Card>
      )}
      {d.paired ? (
        <Tabs defaultValue="notifications">
          <TabsList>
            <TabsTrigger value="notifications">
              <BellIcon /> 알림
            </TabsTrigger>
            <TabsTrigger value="files">
              <FileUpIcon /> 파일
            </TabsTrigger>
            <TabsTrigger value="clipboard">
              <ClipboardIcon /> 클립보드
            </TabsTrigger>
            <TabsTrigger value="contacts">
              <ContactIcon /> 연락처
            </TabsTrigger>
            {d.plugins.includes("kdeconnect_sms") && (
              <TabsTrigger value="sms">
                <MessageSquareIcon /> 문자
              </TabsTrigger>
            )}
          </TabsList>
          <TabsContent value="notifications" className="pt-3">
            <Notifications s={s} d={d} />
          </TabsContent>
          <TabsContent value="files" className="pt-3">
            <Files s={s} d={d} />
          </TabsContent>
          <TabsContent value="clipboard" className="pt-3">
            <ClipboardPanel s={s} d={d} />
          </TabsContent>
          <TabsContent value="contacts" className="pt-3">
            <Contacts d={d} />
          </TabsContent>
          {d.plugins.includes("kdeconnect_sms") && (
            <TabsContent value="sms" className="pt-3">
              <SmsPanel d={d} />
            </TabsContent>
          )}
        </Tabs>
      ) : (
        <p className="text-sm text-muted-foreground">
          페어링하면 알림, 파일, 클립보드, 연락처를 주고받을 수 있습니다.
        </p>
      )}
    </div>
  );
}

function Notifications({ s, d }: { s: KdeconnectStatus; d: KdeDevice }) {
  const post = usePost();
  const narrow = useKdcNarrow();
  const list = s.notifications[d.id] ?? [];
  if (list.length === 0)
    return <p className="text-sm text-muted-foreground">폰에 떠 있는 알림이 없습니다.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {list.map((n) => (
        <li
          key={n.id}
          className="flex items-start gap-3 rounded-lg border p-3"
          data-testid="phone-notification"
        >
          <BellIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="text-xs text-muted-foreground">{n.appName}</div>
            <div className="font-medium">{n.title}</div>
            <div className="text-sm whitespace-pre-wrap">{n.text || n.ticker}</div>
          </div>
          {n.dismissable && (
            <Button
              size="icon-sm"
              variant="ghost"
              className={cn(narrow && "touch-target -my-1.5 -mr-1.5")}
              aria-label={`${n.title} 알림 닫기`}
              onClick={() =>
                void post(`/devices/${encodeURIComponent(d.id)}/notifications/${n.id}/dismiss`)
              }
            >
              <XIcon />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Files({ s, d }: { s: KdeconnectStatus; d: KdeDevice }) {
  const host = useHost();
  const post = usePost();
  const narrow = useKdcNarrow();
  const [path, setPath] = useState("");
  const drop = useRef<HTMLDivElement>(null);
  const send = async (p: string) => {
    const ok = await post(`/devices/${encodeURIComponent(d.id)}/share`, {
      body: { path: p },
      done: "폰으로 보냈습니다",
    });
    if (ok) setPath("");
  };
  const over = useDeskDropTarget(drop, {
    accepts: (pl) => pl.items.some((i) => !i.isDir),
    onDrop: (pl) => {
      for (const i of pl.items) if (!i.isDir) void send(i.path);
    },
  });
  return (
    <div className="flex flex-col gap-4">
      <div
        ref={drop}
        className={cn(
          "flex flex-col gap-2 rounded-lg border-2 border-dashed p-4",
          narrow && "p-3",
          over && "border-primary bg-primary/5",
        )}
      >
        <Label htmlFor="kdc-share-path">
          {narrow ? "폰으로 보낼 파일 경로" : "폰으로 보낼 파일 (파일 앱에서 끌어다 놓아도 됩니다)"}
        </Label>
        <div className="flex gap-2">
          <Input
            id="kdc-share-path"
            placeholder="/문서/보고서.pdf"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            disabled={!d.reachable}
          />
          <Button
            disabled={path.trim() === "" || !d.reachable}
            onClick={() => void send(path.trim())}
          >
            <SendIcon /> 보내기
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">받은 파일</h3>
        {s.received.length === 0 && (
          <p className="text-sm text-muted-foreground">폰에서 공유한 파일이 여기에 보입니다.</p>
        )}
        {s.received.map((f) => (
          <div
            key={`${f.path}${f.at}`}
            className="flex items-center gap-2 text-sm"
            data-testid="received-file"
          >
            <FileUpIcon className="size-4 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate" title={f.path}>
              {f.path}
            </span>
            <span className="text-xs text-muted-foreground">{formatBytes(f.size)}</span>
            <Button
              size="icon-sm"
              variant="ghost"
              className={cn(narrow && "touch-target")}
              aria-label={`${f.name} 폴더 열기`}
              onClick={() =>
                host.openApp("files", { path: f.path.slice(0, f.path.lastIndexOf("/")) || "/" })
              }
            >
              <FolderOpenIcon />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

function ClipboardPanel({ s, d }: { s: KdeconnectStatus; d: KdeDevice }) {
  const host = useHost();
  const post = usePost();
  const [text, setText] = useState("");
  return (
    <div className="flex flex-col gap-4">
      <Card size="sm">
        <CardHeader>
          <CardTitle className="text-sm">폰 클립보드</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {s.clipboard === null ? (
            <p className="text-sm text-muted-foreground">폰에서 복사하면 여기에 나타납니다.</p>
          ) : (
            <>
              <pre
                className="max-h-40 overflow-auto rounded bg-muted p-2 text-sm whitespace-pre-wrap"
                data-testid="phone-clipboard"
              >
                {s.clipboard.text}
              </pre>
              <Button
                size="sm"
                variant="outline"
                className="self-start"
                onClick={() => {
                  const t = s.clipboard?.text ?? "";
                  void navigator.clipboard
                    .writeText(t)
                    .then(() => host.toast({ title: "복사했습니다", severity: "success" }))
                    .catch(() =>
                      host.toast({ title: "브라우저가 복사를 막았습니다", severity: "warning" }),
                    );
                }}
              >
                <CopyIcon /> 이 브라우저에 복사
              </Button>
            </>
          )}
        </CardContent>
      </Card>
      <div className="flex flex-col gap-2">
        <Label htmlFor="kdc-clip">폰으로 보낼 글</Label>
        <Textarea id="kdc-clip" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        <Button
          className="self-start"
          disabled={text === "" || !d.reachable}
          onClick={() =>
            void post(`/devices/${encodeURIComponent(d.id)}/clipboard`, {
              body: { text },
              done: "폰 클립보드로 보냈습니다",
            }).then((ok) => ok && setText(""))
          }
        >
          <SendIcon /> 폰 클립보드로 보내기
        </Button>
      </div>
    </div>
  );
}

function Contacts({ d }: { d: KdeDevice }) {
  const host = useHost();
  const supported = d.plugins.includes("kdeconnect_contacts");
  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <p className="text-muted-foreground">
        폰 연락처를 vCard로 받아 연락처 앱의 가져오기 화면(중복 감지, 병합 미리보기)으로 넘깁니다.
        다시 누르면 폰의 최신 내용으로 다시 가져옵니다.
      </p>
      <Button
        disabled={!supported || !d.reachable}
        onClick={() =>
          // rid: 같은 요청은 한 번만 연다 (창 배치를 복원해도 가져오기 창이 다시 뜨지 않게)
          host.openApp("contacts", { import: "kdeconnect", device: d.id, rid: crypto.randomUUID() })
        }
      >
        <ContactIcon /> 연락처 가져오기
      </Button>
      {!supported && (
        <p className="text-xs text-destructive">폰 앱에서 연락처 공유 플러그인을 켜 주세요.</p>
      )}
    </div>
  );
}
