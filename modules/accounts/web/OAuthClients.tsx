import { useHost } from "@desk/module-sdk/web";
import type { AccountsOverview, OAuthProvider } from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { useMutation } from "@tanstack/react-query";
import { CopyIcon, InfoIcon } from "lucide-react";
import { useState } from "react";
import { accountsApi, errorMessage } from "./api.ts";

// OAuth 앱 등록 안내와 클라이언트 ID/Secret 입력 (T3.2, T3.9, ADR 018). 설치형이라 사용자가 직접 등록한다.

const GUIDE: Record<OAuthProvider, { title: string; console: string; steps: string[] }> = {
  google: {
    title: "Google Cloud",
    console: "https://console.cloud.google.com/apis/credentials",
    steps: [
      "Google Cloud 콘솔에서 새 프로젝트를 만듭니다.",
      "“API 및 서비스 → 라이브러리”에서 Google Calendar API, People API(연락처), Gmail API(메일)를 사용 설정합니다.",
      "“OAuth 동의 화면”: 사용자 유형 ‘외부’, 앱 이름/이메일만 넣고 범위는 비워 둬도 됩니다. 테스트 사용자에 본인 Gmail을 추가합니다.",
      "“사용자 인증 정보 → OAuth 클라이언트 ID 만들기” → 애플리케이션 유형 ‘웹 애플리케이션’, 승인된 리디렉션 URI에 아래 주소를 넣습니다.",
      "만든 클라이언트 ID와 보안 비밀번호를 아래에 붙여 넣습니다.",
      "⚠️ 동의 화면이 ‘테스트’ 상태면 7일마다 다시 연결해야 합니다. “앱 게시”로 프로덕션으로 바꾸면 만료되지 않습니다 (검증 신청은 필요 없음, 동의 화면에 ‘확인되지 않은 앱’ 경고가 나오면 고급 → 이동).",
    ],
  },
  microsoft: {
    title: "Microsoft Entra (Azure)",
    console: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    steps: [
      "Entra 관리 센터 → 앱 등록 → 새 등록. 지원 계정 유형은 개인 계정이면 ‘개인 Microsoft 계정만’, 회사 계정도 쓰면 ‘모든 조직 디렉터리 및 개인 계정’.",
      "리디렉션 URI: 플랫폼 ‘웹’, 아래 주소를 넣습니다.",
      "“인증서 및 암호 → 새 클라이언트 암호”를 만들고 ‘값’을 복사합니다 (나중에 다시 볼 수 없습니다).",
      "“API 권한”에 Microsoft Graph의 offline_access, User.Read, Calendars.ReadWrite, Contacts.Read와 Office 365 Exchange Online의 IMAP.AccessAsUser.All, SMTP.Send를 추가합니다.",
      "애플리케이션(클라이언트) ID와 암호 값을 아래에 넣습니다. 테넌트는 개인 계정만이면 consumers, 둘 다면 common.",
    ],
  },
};

export function OAuthClientsPanel({
  overview,
  onSaved,
}: {
  overview: AccountsOverview;
  onSaved: () => void;
}) {
  const host = useHost();
  const redirect = overview.oauth.redirectUri;
  return (
    <div className="max-w-3xl space-y-6">
      <Alert>
        <InfoIcon />
        <AlertTitle>리디렉션 URI</AlertTitle>
        <AlertDescription>
          {redirect === null ? (
            "공개 주소(PUBLIC_ORIGIN)를 먼저 정해야 합니다."
          ) : (
            <span className="flex items-center gap-2">
              <code
                className="min-w-0 rounded bg-muted px-2 py-0.5 text-xs break-all"
                data-testid="redirect-uri"
              >
                {redirect}
              </code>
              <Button
                size="icon-sm"
                variant="ghost"
                className="shrink-0"
                aria-label="리디렉션 URI 복사"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(redirect)
                    .then(() => host.toast({ title: "복사했습니다", body: redirect }))
                }
              >
                <CopyIcon />
              </Button>
            </span>
          )}
          {!overview.oauth.available && overview.oauth.reason !== null && (
            <p className="mt-1 text-destructive">{overview.oauth.reason}</p>
          )}
        </AlertDescription>
      </Alert>
      {(["google", "microsoft"] as const).map((p) => (
        <ClientForm
          key={p}
          provider={p}
          status={overview.oauth.clients.find((c) => c.provider === p)}
          onSaved={onSaved}
        />
      ))}
    </div>
  );
}

function ClientForm({
  provider,
  status,
  onSaved,
}: {
  provider: OAuthProvider;
  status: AccountsOverview["oauth"]["clients"][number] | undefined;
  onSaved: () => void;
}) {
  const host = useHost();
  const guide = GUIDE[provider];
  const [clientId, setClientId] = useState(status?.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [tenant, setTenant] = useState(status?.tenant ?? "common");
  const save = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        accountsApi.setClient(provider, {
          clientId: clientId.trim(),
          ...(secret.trim() === "" ? {} : { clientSecret: secret.trim() }),
          ...(provider === "microsoft" ? { tenant: tenant.trim() || "common" } : {}),
        }),
      ),
    onSuccess: () => {
      setSecret("");
      onSaved();
      host.toast({ title: `${guide.title} 클라이언트를 저장했습니다`, severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <section className="rounded-lg border p-4" data-testid={`oauth-client-${provider}`}>
      <div className="mb-3 flex items-center gap-2">
        <h3 className="font-medium">{guide.title}</h3>
        {status?.configured === true ? (
          <Badge>등록됨</Badge>
        ) : (
          <Badge variant="secondary">미등록</Badge>
        )}
        <a
          href={guide.console}
          target="_blank"
          rel="noopener"
          className="ml-auto text-xs text-primary underline"
        >
          콘솔 열기
        </a>
      </div>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        {guide.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${provider}-cid`}>클라이언트 ID</Label>
          <Input
            id={`${provider}-cid`}
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            autoComplete="off"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${provider}-secret`}>클라이언트 보안 비밀번호</Label>
          <Input
            id={`${provider}-secret`}
            type="password"
            value={secret}
            placeholder={status?.configured === true ? "(저장됨 — 바꿀 때만 입력)" : ""}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="off"
          />
        </div>
        {provider === "microsoft" && (
          <div className="space-y-1.5">
            <Label htmlFor="ms-tenant">테넌트</Label>
            <Input id="ms-tenant" value={tenant} onChange={(e) => setTenant(e.target.value)} />
          </div>
        )}
        <div className="flex items-end gap-2 sm:col-span-2">
          <Button
            type="submit"
            disabled={
              clientId.trim().length < 8 ||
              (status?.configured !== true && secret.trim().length < 8) ||
              save.isPending
            }
          >
            저장 (본인 확인)
          </Button>
        </div>
      </form>
    </section>
  );
}
