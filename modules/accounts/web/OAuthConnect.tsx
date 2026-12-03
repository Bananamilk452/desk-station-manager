import { useHost } from "@desk/module-sdk/web";
import type { AccountInfo, AccountsOverview, OAuthProvider } from "@desk/shared";
import { Alert, AlertDescription } from "@desk/ui/components/alert";
import { Button } from "@desk/ui/components/button";
import { Checkbox } from "@desk/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Label } from "@desk/ui/components/label";
import { useMutation } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { accountsApi, errorMessage, listenOAuth } from "./api.ts";

// OAuth 연결 (T3.3): 기능을 골라 한 번의 동의로 받는다. 동의는 팝업 창에서 하고 /oauth/callback이 결과를 알려 준다.

type Service = "mail" | "calendar" | "contacts";

const SERVICES: Array<{ id: Service; label: string; hint: Record<OAuthProvider, string> }> = [
  {
    id: "calendar",
    label: "캘린더",
    hint: { google: "일정 읽기/쓰기 (양방향)", microsoft: "Outlook 일정 읽기/쓰기 (양방향)" },
  },
  {
    id: "contacts",
    label: "연락처 가져오기",
    hint: { google: "연락처 읽기 전용 (가져오기)", microsoft: "연락처 읽기 전용" },
  },
  {
    id: "mail",
    label: "메일 (4단계)",
    hint: {
      google: "Gmail 전체 권한(IMAP/SMTP). Google 검증 없는 앱에는 경고가 나옵니다",
      microsoft: "Outlook IMAP/SMTP",
    },
  },
];

export function OAuthConnectDialog({
  provider,
  account,
  overview,
  onClose,
  onOpenSettings,
}: {
  provider: OAuthProvider;
  account: AccountInfo | null;
  overview: AccountsOverview;
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const host = useHost();
  const initial: Service[] =
    account === null
      ? ["calendar", "contacts"]
      : account.services.filter(
          (s): s is Service => s === "mail" || s === "calendar" || s === "contacts",
        );
  const [services, setServices] = useState<Service[]>(
    initial.length === 0 ? ["calendar"] : initial,
  );
  const [waiting, setWaiting] = useState<string | null>(null);
  const client = overview.oauth.clients.find((c) => c.provider === provider);
  const name = provider === "google" ? "Google" : "Microsoft";

  const finished = useRef(false);
  useEffect(() => {
    const offOAuth = listenOAuth(({ ok, message }) => {
      if (finished.current) return;
      if (ok) finished.current = true;
      host.toast({
        title: ok ? `${name} 계정을 연결했습니다` : "연결하지 못했습니다",
        body: message,
        severity: ok ? "success" : "error",
      });
      if (ok) onClose();
      else setWaiting(null);
    });
    // 팝업 메시지를 못 받아도(다른 브라우저 창에서 완료 등) 서버의 계정 변경 이벤트로 닫는다
    const offSse =
      waiting === null
        ? () => undefined
        : host.events.subscribe("accounts", "changed", () => {
            if (finished.current) return;
            finished.current = true;
            host.toast({ title: `${name} 계정을 연결했습니다`, severity: "success" });
            onClose();
          });
    return () => {
      offOAuth();
      offSse();
    };
  });

  const start = useMutation({
    mutationFn: () =>
      host.withReauth(() => accountsApi.startOAuth(provider, services, account?.id ?? null)),
    onSuccess: ({ url }) => {
      const popup = window.open(url, "desk-oauth", "popup,width=520,height=720");
      setWaiting(popup === null ? url : "popup");
    },
    onError: (err) =>
      host.toast({ title: "시작하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const toggle = (s: Service, on: boolean) =>
    setServices((prev) => (on ? [...new Set([...prev, s])] : prev.filter((x) => x !== s)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {account === null ? `${name} 계정 연결` : `${account.identity ?? name} 다시 연결`}
          </DialogTitle>
          <DialogDescription>
            쓸 기능을 고르면 {name} 동의 화면에서 한 번에 권한을 받습니다.
          </DialogDescription>
        </DialogHeader>
        {client?.configured !== true ? (
          <Alert>
            <AlertDescription>
              먼저 {name} OAuth 클라이언트 ID/Secret을 등록해야 합니다.{" "}
              <Button variant="link" className="h-auto p-0" onClick={onOpenSettings}>
                OAuth 앱 설정으로 이동
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-3">
            {SERVICES.map((s) => (
              <div key={s.id} className="flex items-start gap-3">
                <Checkbox
                  id={`svc-${s.id}`}
                  checked={services.includes(s.id)}
                  onCheckedChange={(v) => toggle(s.id, v === true)}
                />
                <div className="grid gap-0.5">
                  <Label htmlFor={`svc-${s.id}`}>{s.label}</Label>
                  <p className="text-xs text-muted-foreground">{s.hint[provider]}</p>
                </div>
              </div>
            ))}
            {waiting !== null && (
              <Alert>
                <AlertDescription>
                  {waiting === "popup" ? (
                    "열린 창에서 로그인하고 권한을 허용하세요. 끝나면 이 창이 자동으로 바뀝니다."
                  ) : (
                    <>
                      팝업이 막혔습니다.{" "}
                      <a href={waiting} target="_blank" rel="noopener" className="underline">
                        여기를 눌러 동의 화면을 여세요
                      </a>
                      .
                    </>
                  )}
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button
            disabled={client?.configured !== true || services.length === 0 || start.isPending}
            onClick={() => start.mutate()}
          >
            <ExternalLinkIcon />
            {name}로 계속 (본인 확인)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
