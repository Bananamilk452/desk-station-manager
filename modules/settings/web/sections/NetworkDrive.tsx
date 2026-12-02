import { apiRequest, useHost } from "@desk/module-sdk/web";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// 네트워크 드라이브 (T2.35, T2.37): SMB 전용 자격증명. 웹 로그인과 분리되어 있고, 바꾸려면 재인증이 필요하다.

const SMB = "/api/modules/files/smb";
const smbStatusSchema = z.object({
  configured: z.boolean(),
  username: z.string().nullable(),
  share: z.string(),
  port: z.number(),
  updatedAt: z.number().nullable(),
});

export function NetworkDriveSection() {
  const host = useHost();
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["smb"],
    queryFn: () => apiRequest(SMB, { schema: smbStatusSchema }),
  });
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const s = status.data;
  const user = username === "" ? (s?.username ?? "desk") : username;
  const valid =
    /^[a-z_][a-z0-9_-]{0,31}$/.test(user) && password.length >= 12 && password === confirm;

  const save = useMutation({
    mutationFn: () =>
      host.withReauth(() => apiRequest(SMB, { method: "PUT", body: { username: user, password } })),
    onSuccess: () => {
      setPassword("");
      setConfirm("");
      void qc.invalidateQueries({ queryKey: ["smb"] });
      host.toast({
        title: "SMB 계정을 저장했습니다",
        body: "몇 초 안에 samba에 반영됩니다",
        severity: "success",
      });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const clear = useMutation({
    mutationFn: () => host.withReauth(() => apiRequest(SMB, { method: "DELETE" })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["smb"] });
      host.toast({ title: "SMB 계정을 지웠습니다", body: "이제 SMB로 접속할 수 없습니다" });
    },
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const hostname = location.hostname;
  const port = s?.port ?? 445;
  const share = s?.share ?? "files";
  const addresses = [
    {
      label: "macOS / Linux",
      value: `smb://${hostname}${port === 445 ? "" : `:${port}`}/${share}`,
    },
    ...(port === 445 ? [{ label: "Windows", value: `\\\\${hostname}\\${share}` }] : []),
  ];

  return (
    <>
      <SectionHeader
        title="네트워크 드라이브"
        description="파일 볼륨을 SMB로 공유합니다. 웹 로그인과 별도인 SMB 전용 계정으로 접속합니다."
      />
      <Alert variant="destructive" className="mb-5">
        <ShieldAlertIcon />
        <AlertTitle>SMB(445 포트)를 인터넷에 열지 마세요</AlertTitle>
        <AlertDescription>
          공유기 포트 포워딩이나 클라우드 방화벽에서 445를 외부에 공개하면 무차별 대입과 취약점 공격
          대상이 됩니다. 내부망이나 VPN(Tailscale 등)에서만 쓰세요.
        </AlertDescription>
      </Alert>

      <section className="mb-6 rounded-lg border p-4" data-testid="smb-status">
        <div className="mb-3 flex items-center gap-2">
          <h3 className="font-medium">현재 상태</h3>
          {s?.configured === true ? (
            <Badge>사용 중</Badge>
          ) : (
            <Badge variant="secondary">계정 없음</Badge>
          )}
        </div>
        {s?.configured === true ? (
          <p className="text-sm text-muted-foreground">
            사용자 <span className="font-mono text-foreground">{s.username}</span> · 마지막 변경{" "}
            {formatDate(s.updatedAt === null ? null : new Date(s.updatedAt).toISOString())}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            SMB 계정이 없어서 아무도 접속할 수 없습니다. 아래에서 만드세요.
          </p>
        )}
        <div className="mt-3 space-y-1.5">
          {addresses.map((a) => (
            <div key={a.label} className="flex items-center gap-2 text-sm">
              <span className="w-28 shrink-0 text-muted-foreground">{a.label}</span>
              <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">
                {a.value}
              </code>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${a.label} 주소 복사`}
                onClick={() =>
                  void navigator.clipboard
                    .writeText(a.value)
                    .then(() => host.toast({ title: "주소를 복사했습니다", body: a.value }))
                }
              >
                <CopyIcon />
              </Button>
            </div>
          ))}
        </div>
      </section>

      <form
        className="max-w-md space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save.mutate();
        }}
      >
        <h3 className="font-medium">{s?.configured === true ? "계정 바꾸기" : "계정 만들기"}</h3>
        <div className="space-y-1.5">
          <Label htmlFor="smb-user">사용자 이름</Label>
          <Input
            id="smb-user"
            value={user}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            영문 소문자로 시작, 소문자/숫자/_/- 최대 32자
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smb-pass">SMB 비밀번호</Label>
          <Input
            id="smb-pass"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          <p className="text-xs text-muted-foreground">
            12자 이상. 웹 로그인 패스워드와 다르게 정하세요.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smb-pass2">비밀번호 확인</Label>
          <Input
            id="smb-pass2"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={!valid || save.isPending}>
            저장 (본인 확인)
          </Button>
          {s?.configured === true && (
            <Button
              type="button"
              variant="outline"
              onClick={() => clear.mutate()}
              disabled={clear.isPending}
            >
              SMB 계정 지우기
            </Button>
          )}
        </div>
      </form>
    </>
  );
}
