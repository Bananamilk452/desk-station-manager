import { apiRequest, useHost } from "@desk/module-sdk/web";
import {
  loginPolicySchema,
  meSchema,
  passkeyListSchema,
  recoveryCodesSchema,
  settingsResponseSchema,
  type LoginPolicy,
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
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Textarea } from "@desk/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FingerprintIcon,
  KeyRoundIcon,
  LifeBuoyIcon,
  LinkIcon,
  NetworkIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// 보안 설정: 로그인 정책 (T1.17), 패스키 관리 (T1.25), 패스워드, 복구 코드, 공개 주소(RP ID 경고), IP allowlist (T1.27)

export function SecuritySection() {
  return (
    <>
      <SectionHeader
        title="보안"
        description="변경하려면 최근 5분 안에 본인 확인(패스키 또는 패스워드)이 필요합니다."
      />
      <div className="flex flex-col gap-4">
        <PasskeysCard />
        <PolicyCard />
        <PasswordCard />
        <RecoveryCard />
        <PublicOriginCard />
        <AllowlistCard />
      </div>
    </>
  );
}

function useToastError() {
  const host = useHost();
  return (title: string) => (err: unknown) =>
    host.toast({ title, body: errorMessage(err), severity: "error" });
}

function PasskeysCard() {
  const host = useHost();
  const queryClient = useQueryClient();
  const onError = useToastError();
  const list = useQuery({
    queryKey: ["passkeys"],
    queryFn: () => apiRequest("/api/auth/passkeys", { schema: passkeyListSchema }),
  });
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: () => host.registerPasskey(name.trim() === "" ? undefined : name.trim()),
    onSuccess: () => {
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["passkeys"] });
      host.toast({ title: "패스키를 등록했습니다", severity: "success" });
    },
    onError: onError("패스키를 등록하지 못했습니다"),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      host.withReauth(() => apiRequest(`/api/auth/passkeys/${id}`, { method: "DELETE" })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["passkeys"] }),
    onError: onError("패스키를 지우지 못했습니다"),
  });
  const currentRpId = list.data?.currentRpId;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FingerprintIcon className="size-4 text-primary" /> 패스키
        </CardTitle>
        <CardDescription>
          패스키는 호스트명(RP ID)에 묶입니다. 현재 RP ID:{" "}
          <code className="rounded bg-muted px-1">{currentRpId ?? "…"}</code>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!window.isSecureContext && (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>HTTPS가 필요합니다</AlertTitle>
            <AlertDescription>
              패스키는 HTTPS 또는 localhost 연결에서만 등록/사용할 수 있습니다.
            </AlertDescription>
          </Alert>
        )}
        <ul className="flex flex-col divide-y rounded-md border">
          {(list.data?.items ?? []).map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <FingerprintIcon className="size-4 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {p.name ?? "패스키"}{" "}
                  {p.rpId !== null && p.rpId !== currentRpId && (
                    <Badge
                      variant="destructive"
                      title="공개 주소가 바뀌어 이 패스키로는 로그인할 수 없습니다"
                    >
                      RP ID 불일치: {p.rpId}
                    </Badge>
                  )}
                  {p.backedUp === true && <Badge variant="secondary">동기화됨</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  등록 {formatDate(p.createdAt)} · 마지막 사용 {formatDate(p.lastUsedAt)}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="패스키 삭제"
                onClick={() => remove.mutate(p.id)}
              >
                <Trash2Icon />
              </Button>
            </li>
          ))}
          {list.data?.items.length === 0 && (
            <li className="px-3 py-4 text-center text-sm text-muted-foreground">
              등록된 패스키가 없습니다
            </li>
          )}
        </ul>
        <div className="flex gap-2">
          <Input
            placeholder="새 패스키 이름 (예: 노트북)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button onClick={() => add.mutate()} disabled={add.isPending || !window.isSecureContext}>
            <FingerprintIcon /> 패스키 추가
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function PolicyCard() {
  const host = useHost();
  const queryClient = useQueryClient();
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => apiRequest("/api/auth/me", { schema: meSchema }),
  });
  const set = useMutation({
    mutationFn: (loginPolicy: LoginPolicy) =>
      host.withReauth(() =>
        apiRequest("/api/auth/policy", {
          method: "PUT",
          body: { loginPolicy },
          schema: z.object({ loginPolicy: loginPolicySchema }),
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      host.toast({ title: "로그인 정책을 바꿨습니다", severity: "success" });
    },
    onError: useToastError()("정책을 바꾸지 못했습니다"),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>로그인 정책</CardTitle>
        <CardDescription>
          패스워드 + 패스키 모두 요구는 패스키가 1개 이상 있어야 켤 수 있습니다.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {me.data !== undefined && (
          <Select
            value={me.data.owner.loginPolicy}
            onValueChange={(v) => set.mutate(loginPolicySchema.parse(v))}
          >
            <SelectTrigger className="w-80">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="passkey_or_password">패스키 또는 패스워드 (기본)</SelectItem>
              <SelectItem value="password_and_passkey">패스워드 + 패스키 모두</SelectItem>
            </SelectContent>
          </Select>
        )}
      </CardContent>
    </Card>
  );
}

function PasswordCard() {
  const host = useHost();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const change = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest("/api/auth/password", { method: "PUT", body: { password: pw } }),
      ),
    onSuccess: () => {
      setPw("");
      setPw2("");
      host.toast({ title: "패스워드를 바꿨습니다", severity: "success" });
    },
    onError: useToastError()("패스워드를 바꾸지 못했습니다"),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRoundIcon className="size-4 text-primary" /> 패스워드 변경
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (pw !== pw2) host.toast({ title: "두 패스워드가 다릅니다", severity: "error" });
            else change.mutate();
          }}
        >
          <Input
            type="password"
            autoComplete="new-password"
            placeholder="새 패스워드 (12자 이상)"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            aria-label="새 패스워드"
          />
          <Input
            type="password"
            autoComplete="new-password"
            placeholder="한 번 더"
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
            aria-label="새 패스워드 확인"
          />
          <Button type="submit" disabled={change.isPending || pw === ""}>
            변경
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function RecoveryCard() {
  const host = useHost();
  const status = useQuery({
    queryKey: ["recovery"],
    queryFn: () =>
      apiRequest("/api/auth/recovery-codes/status", {
        schema: z.object({ remaining: z.number() }),
      }),
  });
  const [codes, setCodes] = useState<string[] | null>(null);
  const reissue = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest("/api/auth/recovery-codes", { method: "POST", schema: recoveryCodesSchema }),
      ),
    onSuccess: (r) => {
      setCodes(r.codes);
      void status.refetch();
    },
    onError: useToastError()("복구 코드를 발급하지 못했습니다"),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LifeBuoyIcon className="size-4 text-primary" /> 복구 코드
        </CardTitle>
        <CardDescription>
          남은 코드 {status.data?.remaining ?? "…"}개. 새로 발급하면 이전 코드는 모두 무효가 됩니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {codes !== null && (
          <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/40 p-3 font-mono text-sm">
            {codes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
        )}
        <Button
          variant="outline"
          className="self-start"
          onClick={() => reissue.mutate()}
          disabled={reissue.isPending}
        >
          새 복구 코드 발급
        </Button>
      </CardContent>
    </Card>
  );
}

function PublicOriginCard() {
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => apiRequest("/api/auth/me", { schema: meSchema }),
  });
  if (me.data === undefined) return null;
  return (
    <PublicOriginForm
      key={me.data.owner.publicOrigin ?? ""}
      current={me.data.owner.publicOrigin}
      passkeyCount={me.data.passkeyCount}
    />
  );
}

function PublicOriginForm({
  current,
  passkeyCount,
}: {
  current: string | null;
  passkeyCount: number;
}) {
  const host = useHost();
  const queryClient = useQueryClient();
  const [origin, setOrigin] = useState(current ?? "");
  const currentHost = current === null ? null : new URL(current).hostname;
  let nextHost: string | null = null;
  try {
    nextHost = origin.trim() === "" ? null : new URL(origin.trim()).hostname;
  } catch {
    nextHost = null;
  }
  const rpChanges = nextHost !== currentHost && passkeyCount > 0;
  const save = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest("/api/auth/public-origin", {
          method: "PUT",
          body: { publicOrigin: origin.trim() === "" ? null : origin.trim() },
          schema: z.object({ rpIdChanged: z.boolean(), passkeyCount: z.number() }),
        }),
      ),
    onSuccess: (r) => {
      void queryClient.invalidateQueries();
      host.toast({
        title: "공개 주소를 저장했습니다",
        ...(r.rpIdChanged && r.passkeyCount > 0
          ? { body: "호스트가 바뀌어 기존 패스키는 쓸 수 없습니다. 새 주소에서 다시 등록하세요." }
          : {}),
        severity: r.rpIdChanged && r.passkeyCount > 0 ? "warning" : "success",
      });
    },
    onError: useToastError()("공개 주소를 저장하지 못했습니다"),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LinkIcon className="size-4 text-primary" /> 공개 주소
        </CardTitle>
        <CardDescription>패스키, Web Push, OAuth가 이 주소에 묶입니다.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex gap-2">
          <Input
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
            placeholder="https://desk.example.com"
            aria-label="공개 주소"
          />
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            저장
          </Button>
        </div>
        {rpChanges && (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertTitle>패스키가 무효가 됩니다</AlertTitle>
            <AlertDescription>
              호스트명이 {currentHost ?? "(없음)"} → {nextHost ?? "(없음)"}로 바뀝니다. 등록된
              패스키 {passkeyCount}개는 새 주소에서 쓸 수 없으니, 저장 후 새 주소에서 패스키를 다시
              등록하세요.
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

function AllowlistCard() {
  const current = useQuery({
    queryKey: ["settings", "security"],
    queryFn: () => apiRequest("/api/settings/security", { schema: settingsResponseSchema }),
  });
  if (current.data === undefined) return null;
  const list = current.data.values["ipAllowlist"];
  const initial = Array.isArray(list) ? list.filter((v) => typeof v === "string").join("\n") : "";
  return <AllowlistForm key={initial} initial={initial} />;
}

function AllowlistForm({ initial }: { initial: string }) {
  const host = useHost();
  const [text, setText] = useState(initial);
  const save = useMutation({
    mutationFn: () =>
      apiRequest("/api/settings/security", {
        method: "PUT",
        body: {
          values: {
            ipAllowlist: text
              .split(/[\n,]/)
              .map((s) => s.trim())
              .filter(Boolean),
          },
        },
        schema: settingsResponseSchema,
      }),
    onSuccess: () => host.toast({ title: "접속 허용 대역을 저장했습니다", severity: "success" }),
    onError: useToastError()("저장하지 못했습니다"),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <NetworkIcon className="size-4 text-primary" /> 접속 허용 대역 (IP allowlist)
        </CardTitle>
        <CardDescription>
          한 줄에 하나씩 IP 또는 CIDR. 기본은 사설망/루프백입니다. 현재 접속 IP가 빠지면 저장되지
          않습니다. 잠겼을 때는 환경변수 <code>IP_ALLOWLIST</code>로 덮어쓸 수 있습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Label htmlFor="allowlist" className="sr-only">
          허용 대역
        </Label>
        <Textarea
          id="allowlist"
          rows={6}
          className="font-mono text-xs"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button className="self-end" onClick={() => save.mutate()} disabled={save.isPending}>
          저장
        </Button>
      </CardContent>
    </Card>
  );
}
