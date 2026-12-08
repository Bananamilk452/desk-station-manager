import { useHost } from "@desk/module-sdk/web";
import {
  credentialAccountInputSchema,
  davConfigSchema,
  imapConfigSchema,
  mailgunConfigSchema,
  type AccountInfo,
  type ConnectionTestResult,
  type CredentialAccountInput,
  type MailSecurity,
} from "@desk/shared";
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
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { cn } from "@desk/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { accountsApi, errorMessage } from "./api.ts";

// 자격증명 계정 입력과 연결 테스트 (T3.6). 저장/수정은 재인증이 필요하다 (T3.8).

export type CredentialKind = "imap" | "dav" | "mailgun";

const TITLES: Record<CredentialKind, string> = {
  imap: "IMAP/SMTP 메일 계정",
  dav: "CalDAV/CardDAV 계정",
  mailgun: "Mailgun",
};

const PORTS = {
  imap: { tls: 993, starttls: 143, none: 143 },
  smtp: { tls: 465, starttls: 587, none: 25 },
} as const;

function Field({
  id,
  label,
  hint,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint !== undefined && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SecuritySelect({
  value,
  onChange,
  id,
}: {
  value: MailSecurity;
  onChange: (v: MailSecurity) => void;
  id: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v === "starttls" || v === "none" ? v : "tls")}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="tls">SSL/TLS</SelectItem>
        <SelectItem value="starttls">STARTTLS</SelectItem>
        <SelectItem value="none">암호화 없음 (권장하지 않음)</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function CredentialDialog({
  kind,
  account,
  onClose,
  onSaved,
}: {
  kind: CredentialKind;
  account: AccountInfo | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const host = useHost();
  const imap0 = imapConfigSchema.safeParse(account?.config).data;
  const dav0 = davConfigSchema.safeParse(account?.config).data;
  const mg0 = mailgunConfigSchema.safeParse(account?.config).data;

  const [label, setLabel] = useState(account?.label ?? TITLES[kind].split(" ")[0] ?? "");
  const [username, setUsername] = useState(imap0?.username ?? dav0?.username ?? "");
  const [password, setPassword] = useState("");
  // IMAP/SMTP
  const [imapHost, setImapHost] = useState(imap0?.imap.host ?? "");
  const [imapSec, setImapSec] = useState<MailSecurity>(imap0?.imap.security ?? "tls");
  const [imapPort, setImapPort] = useState(String(imap0?.imap.port ?? 993));
  const [useSmtp, setUseSmtp] = useState(imap0 === undefined ? true : imap0.smtp !== null);
  const [smtpHost, setSmtpHost] = useState(imap0?.smtp?.host ?? "");
  const [smtpSec, setSmtpSec] = useState<MailSecurity>(imap0?.smtp?.security ?? "starttls");
  const [smtpPort, setSmtpPort] = useState(String(imap0?.smtp?.port ?? 587));
  const [smtpPassword, setSmtpPassword] = useState("");
  // DAV
  const [url, setUrl] = useState(dav0?.url ?? "");
  const [calendar, setCalendar] = useState(dav0?.calendar ?? true);
  const [contacts, setContacts] = useState(dav0?.contacts ?? true);
  // Mailgun
  const [domain, setDomain] = useState(mg0?.domain ?? "");
  const [region, setRegion] = useState<"us" | "eu">(mg0?.region ?? "us");
  const [method, setMethod] = useState<"api" | "smtp">(mg0?.method ?? "api");
  const [smtpUser, setSmtpUser] = useState(mg0?.smtpUsername ?? "");
  const [result, setResult] = useState<ConnectionTestResult | null>(null);

  const config = (): unknown => {
    if (kind === "imap")
      return {
        username,
        imap: { host: imapHost, port: Number(imapPort), security: imapSec },
        smtp: useSmtp ? { host: smtpHost, port: Number(smtpPort), security: smtpSec } : null,
      };
    if (kind === "dav") return { username, url, calendar, contacts };
    return {
      domain,
      region,
      method,
      smtpUsername: method === "smtp" ? smtpUser || `postmaster@${domain}` : null,
    };
  };

  const input = (): CredentialAccountInput | string => {
    const raw =
      kind === "mailgun"
        ? { kind, label, config: config(), secret: password }
        : {
            kind,
            label,
            config: config(),
            password,
            ...(kind === "imap" && smtpPassword !== "" ? { smtpPassword } : {}),
          };
    const parsed = credentialAccountInputSchema.safeParse(raw);
    if (!parsed.success)
      return parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    return parsed.data;
  };

  const test = useMutation({
    mutationFn: async () => {
      if (account !== null && password === "") return accountsApi.test(account.id);
      const i = input();
      if (typeof i === "string") throw new Error(i);
      return accountsApi.testInput(i);
    },
    onSuccess: setResult,
    onError: (err) =>
      host.toast({ title: "테스트하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (account !== null) {
        const body: Record<string, unknown> = { label, config: config() };
        if (password !== "") body[kind === "mailgun" ? "secret" : "password"] = password;
        if (kind === "imap" && smtpPassword !== "") body["smtpPassword"] = smtpPassword;
        return host.withReauth(() => accountsApi.update(account.id, body));
      }
      const i = input();
      if (typeof i === "string") throw new Error(i);
      return host.withReauth(() => accountsApi.create(i));
    },
    onSuccess: () => {
      host.toast({ title: "계정을 저장했습니다", severity: "success" });
      onSaved();
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const secretLabel =
    kind === "mailgun" ? (method === "api" ? "API 키" : "SMTP 비밀번호") : "비밀번호 (앱 비밀번호)";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {account === null ? `${TITLES[kind]} 추가` : `${account.label} 수정`}
          </DialogTitle>
          <DialogDescription>
            {kind === "imap" &&
              "Gmail/Outlook은 OAuth를 권장합니다. 2단계 인증을 쓰면 앱 비밀번호를 넣으세요."}
            {kind === "dav" &&
              "iCloud는 https://caldav.icloud.com/ 과 앱 암호, Nextcloud는 …/remote.php/dav/ 를 씁니다."}
            {kind === "mailgun" &&
              "Mailgun 도메인과 API 키(또는 SMTP 자격증명). 메일 앱의 보내는 주소에서 이 계정으로 보내도록 고릅니다."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field id="acc-label" label="이름">
            <Input id="acc-label" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          {kind === "imap" && (
            <>
              <Field id="acc-user" label="사용자 이름 (보통 이메일 주소)">
                <Input
                  id="acc-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="off"
                />
              </Field>
              {/* 좁은 화면 (바텀 시트): 서버 주소는 한 줄 전체, 보안/포트는 그 아래 */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_9rem_6rem]">
                <Field id="imap-host" label="IMAP 서버" className="col-span-2 sm:col-span-1">
                  <Input
                    id="imap-host"
                    value={imapHost}
                    onChange={(e) => setImapHost(e.target.value)}
                    placeholder="imap.example.com"
                  />
                </Field>
                <Field id="imap-sec" label="보안">
                  <SecuritySelect
                    id="imap-sec"
                    value={imapSec}
                    onChange={(v) => {
                      setImapSec(v);
                      setImapPort(String(PORTS.imap[v]));
                    }}
                  />
                </Field>
                <Field id="imap-port" label="포트">
                  <Input
                    id="imap-port"
                    inputMode="numeric"
                    value={imapPort}
                    onChange={(e) => setImapPort(e.target.value)}
                  />
                </Field>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="use-smtp"
                  checked={useSmtp}
                  onCheckedChange={(v) => setUseSmtp(v === true)}
                />
                <Label htmlFor="use-smtp">SMTP로 보내기</Label>
              </div>
              {useSmtp && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_9rem_6rem]">
                  <Field id="smtp-host" label="SMTP 서버" className="col-span-2 sm:col-span-1">
                    <Input
                      id="smtp-host"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                    />
                  </Field>
                  <Field id="smtp-sec" label="보안">
                    <SecuritySelect
                      id="smtp-sec"
                      value={smtpSec}
                      onChange={(v) => {
                        setSmtpSec(v);
                        setSmtpPort(String(PORTS.smtp[v]));
                      }}
                    />
                  </Field>
                  <Field id="smtp-port" label="포트">
                    <Input
                      id="smtp-port"
                      inputMode="numeric"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                    />
                  </Field>
                </div>
              )}
            </>
          )}
          {kind === "dav" && (
            <>
              <Field id="dav-url" label="서버 주소" hint="https:// 로 시작하는 CalDAV/CardDAV 주소">
                <Input
                  id="dav-url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://cloud.example.com/remote.php/dav/"
                />
              </Field>
              <Field id="acc-user" label="사용자 이름">
                <Input
                  id="acc-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="off"
                />
              </Field>
              <div className="flex gap-6">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="dav-cal"
                    checked={calendar}
                    onCheckedChange={(v) => setCalendar(v === true)}
                  />
                  <Label htmlFor="dav-cal">캘린더</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="dav-card"
                    checked={contacts}
                    onCheckedChange={(v) => setContacts(v === true)}
                  />
                  <Label htmlFor="dav-card">연락처</Label>
                </div>
              </div>
            </>
          )}
          {kind === "mailgun" && (
            <>
              <Field id="mg-domain" label="발송 도메인">
                <Input
                  id="mg-domain"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder="mg.example.com"
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field id="mg-region" label="지역">
                  <Select value={region} onValueChange={(v) => setRegion(v === "eu" ? "eu" : "us")}>
                    <SelectTrigger id="mg-region" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="us">US (api.mailgun.net)</SelectItem>
                      <SelectItem value="eu">EU (api.eu.mailgun.net)</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field id="mg-method" label="방식">
                  <Select
                    value={method}
                    onValueChange={(v) => setMethod(v === "smtp" ? "smtp" : "api")}
                  >
                    <SelectTrigger id="mg-method" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="api">HTTP API</SelectItem>
                      <SelectItem value="smtp">SMTP</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              {method === "smtp" && (
                <Field id="mg-user" label="SMTP 사용자" hint="비우면 postmaster@도메인">
                  <Input
                    id="mg-user"
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                  />
                </Field>
              )}
            </>
          )}
          <Field
            id="acc-pass"
            label={secretLabel}
            hint={account !== null ? "비워 두면 저장된 값을 그대로 씁니다" : undefined}
          >
            <Input
              id="acc-pass"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </Field>
          {kind === "imap" && useSmtp && (
            <Field id="smtp-pass" label="SMTP 비밀번호 (다를 때만)">
              <Input
                id="smtp-pass"
                type="password"
                value={smtpPassword}
                onChange={(e) => setSmtpPassword(e.target.value)}
                autoComplete="new-password"
              />
            </Field>
          )}
          {result !== null && (
            <ul className="rounded-md border p-3 text-sm" data-testid="test-result">
              {result.checks.map((c) => (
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
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => test.mutate()}
              disabled={test.isPending}
            >
              {test.isPending ? "확인 중…" : "연결 테스트"}
            </Button>
            <Button
              type="submit"
              disabled={save.isPending || (account === null && password === "")}
            >
              저장 (본인 확인)
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
