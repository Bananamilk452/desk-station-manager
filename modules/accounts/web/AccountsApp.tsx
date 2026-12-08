import type { AppProps } from "@desk/module-sdk/web";
import { useHost, useNarrow } from "@desk/module-sdk/web";
import type {
  AccountInfo,
  AccountsOverview,
  ConnectionTestResult,
  OAuthProvider,
} from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@desk/ui/components/alert-dialog";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { cn } from "@desk/ui/lib/utils";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { CircleAlertIcon, LinkIcon, PlusIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { accountsApi, errorMessage, listenOAuth } from "./api.ts";
import { CredentialDialog, type CredentialKind } from "./CredentialDialog.tsx";
import { OAuthClientsPanel } from "./OAuthClients.tsx";
import { OAuthConnectDialog } from "./OAuthConnect.tsx";

// 연결된 계정 앱 (T3.1~T3.9): 계정 목록, 추가(OAuth/자격증명), 연결 테스트, 다시 연결, 삭제, OAuth 앱 설정 안내

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

export const KIND_LABEL: Record<AccountInfo["kind"], string> = {
  google: "Google",
  microsoft: "Microsoft",
  imap: "IMAP/SMTP",
  dav: "CalDAV/CardDAV",
  mailgun: "Mailgun",
};
const KIND_ICON: Record<AccountInfo["kind"], string> = {
  google: "🟢",
  microsoft: "🟦",
  imap: "✉️",
  dav: "📇",
  mailgun: "📮",
};
const SERVICE_LABEL: Record<string, string> = {
  mail: "메일",
  send: "보내기",
  calendar: "캘린더",
  contacts: "연락처",
};

export default function AccountsApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Accounts {...props} />
    </QueryClientProvider>
  );
}

type DialogState =
  | { type: "oauth"; provider: OAuthProvider; account: AccountInfo | null }
  | { type: "credential"; kind: CredentialKind; account: AccountInfo | null }
  | null;

function Accounts({ params }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const [tab, setTab] = useState(params["tab"] === "oauth" ? "oauth" : "accounts");
  const [dialog, setDialog] = useState<DialogState>(null);
  const [removing, setRemoving] = useState<AccountInfo | null>(null);
  const [tests, setTests] = useState<Record<string, ConnectionTestResult>>({});
  const overview = useQuery({ queryKey: ["accounts"], queryFn: accountsApi.overview });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["accounts"] });

  useEffect(() => {
    const off = host.events.subscribe("accounts", "changed", refresh);
    // OAuth 팝업(/oauth/callback)이 끝나면 알려 준다
    const offOAuth = listenOAuth(refresh);
    return () => {
      off();
      offOAuth();
    };
  });

  const test = useMutation({
    mutationFn: (a: AccountInfo) => accountsApi.test(a.id),
    onSuccess: (res, a) => {
      setTests((t) => ({ ...t, [a.id]: res }));
      refresh();
      host.toast({
        title: res.ok ? "연결 정상" : "연결 실패",
        body: res.checks.map((c) => `${c.name}: ${c.ok ? "OK" : (c.message ?? "실패")}`).join("\n"),
        severity: res.ok ? "success" : "error",
      });
    },
    onError: (err) =>
      host.toast({ title: "테스트하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (a: AccountInfo) => host.withReauth(() => accountsApi.remove(a.id)),
    onSuccess: () => {
      setRemoving(null);
      refresh();
      host.toast({ title: "계정을 지웠습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const data = overview.data;
  const highlight = params["id"];
  const [rootRef, narrow] = useNarrow();

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-col"
      data-narrow={narrow}
      data-testid="accounts-app"
    >
      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <div
          className={cn(
            "flex items-center justify-between gap-2 border-b px-4 py-2",
            narrow && "px-3",
          )}
        >
          <TabsList className="min-w-0">
            <TabsTrigger value="accounts">계정</TabsTrigger>
            <TabsTrigger value="oauth">OAuth 앱 설정</TabsTrigger>
          </TabsList>
          {tab === "accounts" && (
            <AddMenu onPick={setDialog} oauth={data?.oauth ?? null} narrow={narrow} />
          )}
        </div>
        <TabsContent
          value="accounts"
          className={cn("min-h-0 flex-1 overflow-auto p-4", narrow && "p-3")}
        >
          {data !== undefined && !data.oauth.available && (
            <Alert className="mb-4">
              <ShieldAlertIcon />
              <AlertTitle>Google/Microsoft 연결이 꺼져 있습니다</AlertTitle>
              <AlertDescription>{data.oauth.reason}</AlertDescription>
            </Alert>
          )}
          {overview.isError && (
            <p className="text-sm text-destructive">{errorMessage(overview.error)}</p>
          )}
          {data?.items.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-16 text-center text-muted-foreground">
              <LinkIcon className="size-10 opacity-40" />
              <p>연결된 계정이 없습니다. 오른쪽 위의 “계정 추가”로 시작하세요.</p>
            </div>
          )}
          <div className="grid gap-3" data-testid="account-list">
            {data?.items.map((a) => (
              <AccountCard
                key={a.id}
                account={a}
                highlight={highlight === a.id}
                narrow={narrow}
                test={tests[a.id]}
                testing={test.isPending && test.variables.id === a.id}
                onTest={() => test.mutate(a)}
                onReconnect={() =>
                  a.kind === "google" || a.kind === "microsoft"
                    ? setDialog({ type: "oauth", provider: a.kind, account: a })
                    : setDialog({ type: "credential", kind: a.kind, account: a })
                }
                onRemove={() => setRemoving(a)}
              />
            ))}
          </div>
        </TabsContent>
        <TabsContent
          value="oauth"
          className={cn("min-h-0 flex-1 overflow-auto p-4", narrow && "p-3")}
        >
          {data !== undefined && <OAuthClientsPanel overview={data} onSaved={refresh} />}
        </TabsContent>
      </Tabs>

      {dialog?.type === "oauth" && data !== undefined && (
        <OAuthConnectDialog
          provider={dialog.provider}
          account={dialog.account}
          overview={data}
          onClose={() => setDialog(null)}
          onOpenSettings={() => {
            setDialog(null);
            setTab("oauth");
          }}
        />
      )}
      {dialog?.type === "credential" && (
        <CredentialDialog
          kind={dialog.kind}
          account={dialog.account}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            refresh();
          }}
        />
      )}
      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{removing?.label} 계정을 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>
              저장된 토큰/비밀번호가 지워지고, 이 계정의 캘린더와 연락처 동기화가 멈춥니다. 원본
              서비스의 데이터는 지워지지 않습니다. Google/Microsoft는 계정 보안 설정에서 앱 접근
              권한도 함께 지우세요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => removing !== null && remove.mutate(removing)}
              disabled={remove.isPending}
            >
              지우기 (본인 확인)
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AddMenu({
  onPick,
  oauth,
  narrow,
}: {
  onPick: (d: DialogState) => void;
  oauth: AccountsOverview["oauth"] | null;
  narrow: boolean;
}) {
  const disabled = oauth?.available !== true;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size={narrow ? "lg" : "sm"} className="shrink-0">
          <PlusIcon />
          계정 추가
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>OAuth (한 번에 여러 기능 동의)</DropdownMenuLabel>
        <DropdownMenuItem
          disabled={disabled}
          onSelect={() => onPick({ type: "oauth", provider: "google", account: null })}
        >
          🟢 Google (Gmail, 캘린더, 연락처)
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled}
          onSelect={() => onPick({ type: "oauth", provider: "microsoft", account: null })}
        >
          🟦 Microsoft (Outlook, 캘린더)
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>자격증명</DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={() => onPick({ type: "credential", kind: "imap", account: null })}
        >
          ✉️ IMAP/SMTP 메일
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => onPick({ type: "credential", kind: "dav", account: null })}
        >
          📇 CalDAV/CardDAV (iCloud, Nextcloud…)
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => onPick({ type: "credential", kind: "mailgun", account: null })}
        >
          📮 Mailgun (API/SMTP)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountCard({
  account: a,
  highlight,
  narrow,
  test,
  testing,
  onTest,
  onReconnect,
  onRemove,
}: {
  account: AccountInfo;
  highlight: boolean;
  narrow: boolean;
  test: ConnectionTestResult | undefined;
  testing: boolean;
  onTest: () => void;
  onReconnect: () => void;
  onRemove: () => void;
}) {
  const oauth = a.kind === "google" || a.kind === "microsoft";
  return (
    <section
      className={cn(
        "rounded-lg border bg-card p-4",
        narrow && "p-3",
        highlight && "ring-2 ring-primary",
      )}
      data-testid="account-card"
      data-status={a.status}
    >
      {/* 좁은 화면 (모바일): 버튼을 오른쪽 열 대신 내용 아래 한 줄로 */}
      <div className={cn("flex items-start gap-3", narrow && "flex-wrap")}>
        <div className="text-2xl leading-none">{KIND_ICON[a.kind]}</div>
        <div className={cn("min-w-0 flex-1", narrow && "wrap-anywhere")}>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">{a.label}</h3>
            <span className="text-xs text-muted-foreground">{KIND_LABEL[a.kind]}</span>
            {a.status === "ok" ? (
              <Badge variant="secondary">정상</Badge>
            ) : a.status === "reauth" ? (
              <Badge variant="destructive">다시 연결 필요</Badge>
            ) : (
              <Badge variant="outline" className="border-destructive text-destructive">
                오류
              </Badge>
            )}
          </div>
          <p className="truncate text-sm text-muted-foreground">{a.identity ?? "-"}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {a.services.map((s) => (
              <Badge key={s} variant="outline">
                {SERVICE_LABEL[s] ?? s}
              </Badge>
            ))}
            {a.services.length === 0 && (
              <span className="text-xs text-muted-foreground">기능 없음</span>
            )}
          </div>
          {a.lastError !== null && (
            <p className="mt-2 flex items-start gap-1 text-xs text-destructive">
              <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
              {a.lastError}
            </p>
          )}
          {test !== undefined && (
            <ul className="mt-2 space-y-0.5 text-xs">
              {test.checks.map((c) => (
                <li
                  key={c.name}
                  className={c.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}
                >
                  {c.ok ? "✓" : "✗"} {c.name}
                  {c.message !== null && ` — ${c.message}`}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div
          className={cn(
            "flex shrink-0 flex-col gap-1.5 sm:flex-row",
            narrow && "w-full flex-row flex-wrap sm:flex-wrap",
          )}
        >
          <Button size={narrow ? "lg" : "sm"} variant="outline" onClick={onTest} disabled={testing}>
            <RefreshCwIcon className={cn(testing && "animate-spin")} />
            연결 테스트
          </Button>
          <Button
            size={narrow ? "lg" : "sm"}
            variant={a.status === "reauth" ? "default" : "outline"}
            onClick={onReconnect}
          >
            {oauth ? "다시 연결" : "수정"}
          </Button>
          <Button
            size={narrow ? "lg" : "sm"}
            variant="ghost"
            className="text-destructive"
            onClick={onRemove}
          >
            지우기
          </Button>
        </div>
      </div>
    </section>
  );
}
