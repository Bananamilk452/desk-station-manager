import { apiRequest } from "@desk/module-sdk/web";
import { loginResultSchema } from "@desk/shared";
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
import { Separator } from "@desk/ui/components/separator";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FingerprintIcon, KeyRoundIcon, LifeBuoyIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { statusQuery } from "../api/queries.ts";
import { authenticatePasskey, describeError } from "../lib/webauthn.ts";
import { AuthLayout } from "./AuthLayout.tsx";

// 로그인 (T1.16, T1.17, T1.23)

const recoveryResult = z.object({ status: z.literal("ok"), remaining: z.number() });

/** 로그인 경로 컴포넌트 (router.tsx에서 lazyRouteComponent로 로드) */
export function LoginRoute() {
  const search = useSearch({ from: "/login" });
  return <LoginPage redirect={search.redirect} />;
}

export function LoginPage({ redirect }: { redirect?: string | undefined }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useQuery(statusQuery);
  const [mode, setMode] = useState<"password" | "passkey-step" | "recovery">("password");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const passkeyPossible = status.data?.passkeyAvailable === true && window.isSecureContext;

  const done = async () => {
    await queryClient.invalidateQueries();
    const target =
      redirect !== undefined && redirect.startsWith("/") && !redirect.startsWith("//")
        ? redirect
        : "/";
    await navigate({ to: target });
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const loginPassword = () =>
    run(async () => {
      const r = await apiRequest("/api/auth/login/password", {
        method: "POST",
        body: { password },
        schema: loginResultSchema,
      });
      setPassword("");
      if (r.status === "passkey_required") setMode("passkey-step");
      else await done();
    });

  const loginPasskey = () =>
    run(async () => {
      await authenticatePasskey("/api/auth/login/passkey", loginResultSchema);
      await done();
    });

  const loginRecovery = () =>
    run(async () => {
      const r = await apiRequest("/api/auth/login/recovery", {
        method: "POST",
        body: { code },
        schema: recoveryResult,
      });
      sessionStorage.setItem("desk.recoveryRemaining", String(r.remaining));
      await done();
    });

  const notice = status.data?.restoreNotice ?? null;

  return (
    <AuthLayout>
      {notice !== null && (
        <div
          className="mb-3 rounded-md border border-sky-400/60 bg-sky-500/10 p-3 text-sm"
          data-testid="restore-notice"
        >
          <p className="font-medium">백업({notice.fromVersion})에서 복원했습니다</p>
          <p className="text-muted-foreground">
            백업할 때의 패스워드나 복구 코드로 로그인하세요.
            {notice.originChanged &&
              " 공개 주소가 바뀌어 이전 패스키는 이 주소에서 쓸 수 없습니다. 로그인한 뒤 설정에서 패스키를 다시 등록하세요."}
          </p>
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            {mode === "recovery"
              ? "복구 코드로 로그인"
              : mode === "passkey-step"
                ? "패스키 확인"
                : "로그인"}
          </CardTitle>
          <CardDescription>
            {mode === "passkey-step"
              ? "이 설치는 패스워드와 패스키를 모두 요구합니다. 패스키로 한 번 더 확인하세요."
              : mode === "recovery"
                ? "설치할 때 받은 복구 코드 하나를 입력하세요. 한 번 쓴 코드는 다시 쓸 수 없습니다."
                : "Desk Station에 다시 오신 것을 환영합니다."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {mode === "password" && (
            <>
              {passkeyPossible && status.data?.loginPolicy !== "password_and_passkey" && (
                <>
                  <Button size="lg" onClick={() => void loginPasskey()} disabled={busy}>
                    <FingerprintIcon /> 패스키로 로그인
                  </Button>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <Separator className="flex-1" /> 또는 <Separator className="flex-1" />
                  </div>
                </>
              )}
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void loginPassword();
                }}
              >
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="password">패스워드</Label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    autoFocus={!passkeyPossible}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  variant={passkeyPossible ? "outline" : "default"}
                  size="lg"
                  disabled={busy || password === ""}
                >
                  <KeyRoundIcon /> 패스워드로 로그인
                </Button>
              </form>
            </>
          )}
          {mode === "passkey-step" && (
            <Button size="lg" onClick={() => void loginPasskey()} disabled={busy} autoFocus>
              <FingerprintIcon /> 패스키로 확인
            </Button>
          )}
          {mode === "recovery" && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void loginRecovery();
              }}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="code">복구 코드</Label>
                <Input
                  id="code"
                  autoComplete="one-time-code"
                  placeholder="XXXXX-XXXXX"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoFocus
                  className="font-mono uppercase"
                />
              </div>
              <Button type="submit" size="lg" disabled={busy || code.trim() === ""}>
                복구 코드로 로그인
              </Button>
            </form>
          )}
          {error !== null && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button
            variant="link"
            size="sm"
            className="self-center"
            onClick={() => {
              setError(null);
              setMode(mode === "recovery" ? "password" : "recovery");
            }}
          >
            <LifeBuoyIcon />{" "}
            {mode === "recovery" ? "패스워드로 돌아가기" : "패스워드와 패스키를 모두 잃어버렸나요?"}
          </Button>
          {mode === "recovery" && (
            <p className="text-center text-xs text-muted-foreground">
              복구 코드도 없다면 서버에서{" "}
              <code className="rounded bg-muted px-1">
                docker compose exec gateway pnpm cli reset-password
              </code>
            </p>
          )}
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
