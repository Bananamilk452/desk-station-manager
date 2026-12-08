import { apiRequest } from "@desk/module-sdk/web";
import {
  recoveryCodesSchema,
  setupStateSchema,
  type HttpsCheck,
  type SetupState,
} from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Checkbox } from "@desk/ui/components/checkbox";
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
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BellRingIcon,
  BotIcon,
  CheckCircle2Icon,
  CopyIcon,
  DownloadIcon,
  FingerprintIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LinkIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { enablePush, getPushState } from "../lib/push.ts";
import { describeError, registerPasskey } from "../lib/webauthn.ts";
import { AuthLayout } from "../auth/AuthLayout.tsx";
import { RestoreFlow } from "./RestoreFlow.tsx";

// 최초 실행 마법사 UI (T1.8~T1.14, SPEC 6.2). 설치 전에는 이 화면만 열린다 (router.tsx).

const STEPS = [
  "설정 토큰",
  "기본 정보",
  "패스워드",
  "패스키",
  "복구 코드",
  "확인",
  "선택 설정",
] as const;
const okSchema = z.object({ ok: z.boolean() });

export function SetupWizard() {
  const [step, setStep] = useState(0);
  const [state, setState] = useState<SetupState | null>(null);
  // T14.10: 설정 토큰 다음에 "새로 설치" / "백업에서 복원"을 고른다 (backup 서비스가 있을 때만)
  const [mode, setMode] = useState<"choose" | "new" | "restore">("new");

  if (mode === "restore") {
    return (
      <AuthLayout wide>
        <Card>
          <RestoreFlow onBack={() => setMode("choose")} />
        </Card>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout wide>
      <ol className="mb-4 flex flex-wrap justify-center gap-1.5" aria-label="진행 단계">
        {STEPS.map((label, i) => (
          <li
            key={label}
            className={cn(
              "rounded-full px-2.5 py-1 text-xs",
              i === step
                ? "bg-primary text-primary-foreground"
                : i < step
                  ? "bg-secondary text-secondary-foreground"
                  : "bg-background/60 text-muted-foreground",
            )}
            aria-current={i === step ? "step" : undefined}
          >
            {i + 1}. {label}
          </li>
        ))}
      </ol>
      <Card>
        {step === 0 && mode !== "choose" && (
          <TokenStep
            onDone={(s) => {
              setState(s);
              if (s.restoreAvailable) setMode("choose");
              else setStep(1);
            }}
          />
        )}
        {step === 0 && mode === "choose" && (
          <ChooseStep
            onNew={() => {
              setMode("new");
              setStep(1);
            }}
            onRestore={() => setMode("restore")}
          />
        )}
        {step === 1 && state !== null && (
          <BasicsStep
            state={state}
            onDone={(s) => {
              setState(s);
              setStep(2);
            }}
          />
        )}
        {step === 2 && state !== null && (
          <PasswordStep
            onDone={(s) => {
              setState(s);
              setStep(3);
            }}
          />
        )}
        {step === 3 && state !== null && (
          <PasskeyStep
            state={state}
            onDone={(s) => {
              setState(s);
              setStep(4);
            }}
          />
        )}
        {step === 4 && <RecoveryStep onDone={() => setStep(5)} />}
        {step === 5 && state !== null && <ConfirmStep state={state} onDone={() => setStep(6)} />}
        {step === 6 && <OptionalStep />}
      </Card>
    </AuthLayout>
  );
}

function ChooseStep({ onNew, onRestore }: { onNew: () => void; onRestore: () => void }) {
  return (
    <>
      <CardHeader>
        <CardTitle>어떻게 시작할까요?</CardTitle>
        <CardDescription>
          처음 설치하거나, 이전 서버의 백업(아카이브 파일 또는 restic 저장소)에서 소유자 계정, 설정,
          데이터를 그대로 가져옵니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        <Button
          variant="outline"
          className="h-auto flex-col items-start gap-1 p-4 text-left"
          onClick={onNew}
          data-testid="setup-new"
        >
          <span className="font-medium">새로 설치</span>
          <span className="text-xs whitespace-normal text-muted-foreground">
            패스워드, 패스키, 복구 코드를 새로 만든다
          </span>
        </Button>
        <Button
          variant="outline"
          className="h-auto flex-col items-start gap-1 p-4 text-left"
          onClick={onRestore}
          data-testid="setup-restore"
        >
          <span className="font-medium">백업에서 복원</span>
          <span className="text-xs whitespace-normal text-muted-foreground">
            이전 서버에서 내보낸 아카이브나 백업 저장소 + 백업 암호
          </span>
        </Button>
      </CardContent>
    </>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  return { busy, error, run, setError };
}

function ErrorText({ error }: { error: string | null }) {
  return error === null ? null : (
    <p className="text-sm text-destructive" role="alert">
      {error}
    </p>
  );
}

const fetchState = () => apiRequest("/api/setup/state", { schema: setupStateSchema });

function TokenStep({ onDone }: { onDone: (s: SetupState) => void }) {
  const [token, setToken] = useState("");
  const { busy, error, run } = useAction();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await apiRequest("/api/setup/token", {
            method: "POST",
            body: { token: token.trim() },
            schema: okSchema,
          });
          onDone(await fetchState());
        });
      }}
    >
      <CardHeader>
        <CardTitle>설치를 시작합니다</CardTitle>
        <CardDescription>
          다른 사람이 먼저 설치하지 못하도록, 서버 로그에 출력된 1회용 설정 토큰을 입력하세요.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs text-muted-foreground">
          docker compose logs gateway | grep &quot;setup token&quot;{"\n"}# 또는: docker compose
          exec gateway cat /config/setup-token
        </pre>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="token">설정 토큰</Label>
          <Input
            id="token"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <ErrorText error={error} />
      </CardContent>
      <CardFooter className="justify-end">
        <Button type="submit" disabled={busy || token.trim() === ""}>
          다음
        </Button>
      </CardFooter>
    </form>
  );
}

function CheckRow({ ok, label, detail }: { ok: boolean | null; label: string; detail?: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok === true ? (
        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-500" />
      ) : ok === false ? (
        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
      ) : (
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-chart-4" />
      )}
      <span>
        {label}
        {detail !== undefined && (
          <span className="block text-xs text-muted-foreground">{detail}</span>
        )}
      </span>
    </li>
  );
}

export function HttpsCheckList({ check }: { check: HttpsCheck }) {
  return (
    <ul
      className="flex flex-col gap-1.5 rounded-md border bg-muted/40 p-3"
      data-testid="https-check"
    >
      <CheckRow
        ok={check.https}
        label={check.https ? "현재 연결은 HTTPS입니다" : "현재 연결은 HTTPS가 아닙니다"}
        detail={check.selfOrigin}
      />
      <CheckRow
        ok={check.secureContext}
        label={
          check.secureContext
            ? "보안 컨텍스트: 패스키와 Push를 쓸 수 있습니다"
            : "보안 컨텍스트가 아닙니다: 패스키와 Push가 비활성화됩니다"
        }
        {...(check.https || !check.secureContext
          ? {}
          : { detail: "localhost 접속이라 허용됩니다. 다른 기기에서는 HTTPS 주소가 필요합니다." })}
      />
      <CheckRow
        ok={check.publicOriginIsHttps}
        label={
          check.publicOrigin === null
            ? "공개 주소가 아직 없습니다"
            : check.publicOriginIsHttps
              ? "공개 주소가 HTTPS입니다"
              : "공개 주소가 HTTPS가 아닙니다"
        }
        {...(check.publicOrigin === null ? {} : { detail: check.publicOrigin })}
      />
      {check.matchesPublicOrigin === false && (
        <CheckRow
          ok={null}
          label="지금 접속한 주소가 공개 주소와 다릅니다"
          detail="패스키는 공개 주소의 호스트명에 묶이므로 공개 주소로 접속해 등록하는 것을 권장합니다."
        />
      )}
    </ul>
  );
}

function BasicsStep({ state, onDone }: { state: SetupState; onDone: (s: SetupState) => void }) {
  const timezones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  const [locale, setLocale] = useState(state.basics.locale);
  const [timezone, setTimezone] = useState(
    state.basics.timezone || new Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [origin, setOrigin] = useState(state.basics.publicOrigin ?? window.location.origin);
  const { busy, error, run } = useAction();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          onDone(
            await apiRequest("/api/setup/basics", {
              method: "PUT",
              body: { locale, timezone, publicOrigin: origin.trim() === "" ? null : origin.trim() },
              schema: setupStateSchema,
            }),
          );
        });
      }}
    >
      <CardHeader>
        <CardTitle>기본 정보</CardTitle>
        <CardDescription>언어와 시간대, 브라우저에서 접속할 공개 주소를 정합니다.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="locale">언어</Label>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger id="locale" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ko">한국어</SelectItem>
              <SelectItem value="en">English</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tz">시간대</Label>
          <Input
            id="tz"
            list="tz-list"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          />
          <datalist id="tz-list">
            {timezones.map((tz) => (
              <option key={tz} value={tz} />
            ))}
          </datalist>
        </div>
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor="origin">
            <LinkIcon className="size-3.5" /> 공개 주소 (PUBLIC_ORIGIN)
          </Label>
          <Input
            id="origin"
            placeholder="https://desk.example.com"
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            scheme://host[:port] 형식. 패스키(WebAuthn), Web Push, OAuth가 이 주소에 묶이므로 HTTPS
            도메인을 권장합니다.
          </p>
        </div>
        <div className="sm:col-span-2">
          <HttpsCheckList check={state.httpsCheck} />
        </div>
        <div className="sm:col-span-2">
          <ErrorText error={error} />
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <Button type="submit" disabled={busy}>
          저장하고 다음
        </Button>
      </CardFooter>
    </form>
  );
}

function PasswordStep({ onDone }: { onDone: (s: SetupState) => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const { busy, error, run, setError } = useAction();
  const length = [...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(pw)].length;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (pw !== pw2) {
          setError("두 패스워드가 다릅니다");
          return;
        }
        void run(async () =>
          onDone(
            await apiRequest("/api/setup/password", {
              method: "POST",
              body: { password: pw },
              schema: setupStateSchema,
            }),
          ),
        );
      }}
    >
      <CardHeader>
        <CardTitle>패스워드 설정</CardTitle>
        <CardDescription>
          길이가 가장 중요합니다. 12자 이상, 기억하기 쉬운 여러 단어 문장을 권장합니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pw">패스워드</Label>
          <Input
            id="pw"
            type="password"
            autoComplete="new-password"
            autoFocus
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
          <p
            className={cn(
              "text-xs",
              length >= 12 ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
            )}
          >
            {length} / 12자 이상
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pw2">패스워드 확인</Label>
          <Input
            id="pw2"
            type="password"
            autoComplete="new-password"
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
          />
        </div>
        <ErrorText error={error} />
      </CardContent>
      <CardFooter className="justify-end">
        <Button type="submit" disabled={busy || length < 12 || pw2 === ""}>
          <KeyRoundIcon /> 패스워드 저장
        </Button>
      </CardFooter>
    </form>
  );
}

function PasskeyStep({ state, onDone }: { state: SetupState; onDone: (s: SetupState) => void }) {
  const { busy, error, run } = useAction();
  const [name, setName] = useState("이 기기");
  const secure = state.httpsCheck.secureContext && window.isSecureContext;
  return (
    <>
      <CardHeader>
        <CardTitle>패스키 등록</CardTitle>
        <CardDescription>
          지문/얼굴/기기 PIN으로 로그인할 수 있게 합니다. 나중에 설정 앱에서도 등록할 수 있습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {secure ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pkname">패스키 이름</Label>
              <Input id="pkname" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            {state.passkeyCount > 0 && (
              <Badge variant="secondary">등록된 패스키 {state.passkeyCount}개</Badge>
            )}
          </>
        ) : (
          <Alert>
            <ShieldAlertIcon />
            <AlertTitle>지금은 패스키를 등록할 수 없습니다</AlertTitle>
            <AlertDescription>
              패스키(WebAuthn)는 HTTPS 또는 localhost 연결에서만 동작합니다. 현재 연결(
              {state.httpsCheck.selfOrigin})은 보안 컨텍스트가 아니므로 이 단계를 건너뛰고, HTTPS
              공개 주소를 구성한 뒤 설정 앱 → 보안에서 등록하세요.
            </AlertDescription>
          </Alert>
        )}
        <ErrorText error={error} />
      </CardContent>
      <CardFooter className="justify-between">
        <Button variant="ghost" onClick={() => onDone(state)}>
          {state.passkeyCount > 0 ? "다음" : "건너뛰기"}
        </Button>
        {secure && (
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await registerPasskey("/api/setup/passkey", name);
                onDone(await fetchState());
              })
            }
          >
            <FingerprintIcon /> 패스키 등록
          </Button>
        )}
      </CardFooter>
    </>
  );
}

function RecoveryStep({ onDone }: { onDone: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const issued = useRef(false);
  useEffect(() => {
    // 마운트할 때 한 번만 발급한다 (StrictMode의 이중 실행 방지)
    if (issued.current) return;
    issued.current = true;
    apiRequest("/api/setup/recovery-codes", { method: "POST", schema: recoveryCodesSchema })
      .then((r) => setCodes(r.codes))
      .catch((err: unknown) => setError(describeError(err)));
  }, []);
  const busy = codes === null && error === null;
  const text = (codes ?? []).join("\n");
  return (
    <>
      <CardHeader>
        <CardTitle>복구 코드</CardTitle>
        <CardDescription>
          패스워드와 패스키를 모두 잃었을 때 쓰는 1회용 코드입니다.{" "}
          <strong>지금 한 번만 보여 줍니다.</strong> 안전한 곳에 저장하세요.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div
          className="grid grid-cols-2 gap-2 rounded-md border bg-muted/40 p-4 font-mono text-sm"
          data-testid="recovery-codes"
        >
          {(codes ?? []).map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void navigator.clipboard.writeText(text)}
            disabled={codes === null}
          >
            <CopyIcon /> 복사
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={codes === null}
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([`Desk Station 복구 코드\n\n${text}\n`], { type: "text/plain" }),
              );
              const a = document.createElement("a");
              a.href = url;
              a.download = "desk-station-recovery-codes.txt";
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <DownloadIcon /> 파일로 저장
          </Button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={saved} onCheckedChange={(v) => setSaved(v === true)} /> 복구 코드를
          안전한 곳에 저장했습니다
        </label>
        <ErrorText error={error} />
      </CardContent>
      <CardFooter className="justify-end">
        <Button onClick={onDone} disabled={busy || !saved || codes === null}>
          다음
        </Button>
      </CardFooter>
    </>
  );
}

function ConfirmStep({ state, onDone }: { state: SetupState; onDone: () => void }) {
  const [ack, setAck] = useState(false);
  const { busy, error, run } = useAction();
  const queryClient = useQueryClient();
  return (
    <>
      <CardHeader>
        <CardTitle>마지막으로 확인해 주세요</CardTitle>
        <CardDescription>설치를 마치면 설정 API는 영구히 잠깁니다.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Alert>
          <HardDriveIcon />
          <AlertTitle>마스터 키를 백업하세요</AlertTitle>
          <AlertDescription>
            API 키, OAuth 토큰 같은 시크릿은 마스터 키로 암호화됩니다. 이 키를 잃으면 복구할 수
            없습니다.
            {state.masterKey.path !== null ? (
              <>
                {" "}
                현재 키 위치: <code className="rounded bg-muted px-1">
                  {state.masterKey.path}
                </code>{" "}
                (config 볼륨) — 백업 대상에 꼭 넣으세요.
              </>
            ) : (
              <>
                {" "}
                현재 키는{" "}
                {state.masterKey.source === "env" ? "환경변수 MASTER_KEY" : "Docker secret"}에서
                읽었습니다. 그 값을 따로 보관하세요.
              </>
            )}
          </AlertDescription>
        </Alert>
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>SMB(445 포트)를 인터넷에 열지 마세요</AlertTitle>
          <AlertDescription>
            파일 공유(Samba)는 내부망 전용입니다. 공유기에서 445/139 포트를 포워딩하지 마세요. SMB
            계정은 웹 로그인과 별도로 설정 앱에서 관리합니다.
          </AlertDescription>
        </Alert>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} /> 위 내용을
          확인했습니다
        </label>
        <ErrorText error={error} />
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          disabled={!ack || busy}
          onClick={() =>
            void run(async () => {
              await apiRequest("/api/setup/complete", { method: "POST", schema: okSchema });
              await queryClient.invalidateQueries();
              onDone();
            })
          }
        >
          설치 완료
        </Button>
      </CardFooter>
    </>
  );
}

function OptionalStep() {
  const navigate = useNavigate();
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  // 딥링크(/app/<appId>)로 가면 셸이 로그인 뒤 그 앱 창을 연다 (router.tsx). 딥링크는 앱 하나만 열 수 있다
  const [openAfter, setOpenAfter] = useState<"llm-settings" | "accounts" | null>(null);
  const toggleOpen = (appId: "llm-settings" | "accounts", on: boolean) =>
    setOpenAfter(on ? appId : (cur) => (cur === appId ? null : cur));
  const { busy, run } = useAction();
  return (
    <>
      <CardHeader>
        <CardTitle>설치 완료 🌸</CardTitle>
        <CardDescription>
          아래 항목은 선택 사항입니다. 언제든 설정 앱에서 바꿀 수 있습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <div className="flex items-start gap-2">
            <BellRingIcon className="mt-0.5 size-4 text-primary" />
            <div>
              <p className="text-sm font-medium">알림 허용</p>
              <p className="text-xs text-muted-foreground">
                {pushMsg ?? "탭이 닫혀 있어도 이 기기로 Push 알림을 받습니다."}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const s = await getPushState();
                if (!s.supported) {
                  setPushMsg(s.reason ?? "지원하지 않습니다");
                  return;
                }
                try {
                  await enablePush();
                  setPushMsg("이 기기에서 Push 알림을 받습니다.");
                } catch (err) {
                  setPushMsg(describeError(err));
                }
              })
            }
          >
            허용
          </Button>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-md border p-3">
          <div className="flex items-start gap-2">
            <BotIcon className="mt-0.5 size-4 text-primary" />
            <div>
              <p className="text-sm font-medium">LLM provider 연결</p>
              <p className="text-xs text-muted-foreground">
                에이전트와 요약 기능에 쓸 OpenAI, Anthropic, Ollama 같은 provider는 바탕화면의 “LLM
                설정” 앱에서 연결합니다. 키 저장에는 로그인이 필요해 설치 뒤에 진행합니다.
              </p>
              <label className="mt-2 flex items-center gap-2 text-sm">
                <Checkbox
                  checked={openAfter === "llm-settings"}
                  onCheckedChange={(v) => toggleOpen("llm-settings", v === true)}
                  data-testid="setup-open-llm"
                />
                바탕화면에서 LLM 설정 열기
              </label>
            </div>
          </div>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-md border p-3">
          <div className="flex items-start gap-2">
            <LinkIcon className="mt-0.5 size-4 text-primary" />
            <div>
              <p className="text-sm font-medium">외부 계정 연결 (Google, Microsoft 등)</p>
              <p className="text-xs text-muted-foreground">
                메일, 캘린더, 연락처에 쓸 Google, Microsoft, IMAP/SMTP, CalDAV/CardDAV 계정은
                바탕화면의 “연결된 계정” 앱에서 연결합니다. Google과 Microsoft는 OAuth 클라이언트
                등록과 HTTPS 공개 주소가 필요하며, 등록 방법은 앱 안에서 안내합니다.
              </p>
              <label className="mt-2 flex items-center gap-2 text-sm">
                <Checkbox
                  checked={openAfter === "accounts"}
                  onCheckedChange={(v) => toggleOpen("accounts", v === true)}
                  data-testid="setup-open-accounts"
                />
                바탕화면에서 연결된 계정 열기
              </label>
            </div>
          </div>
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={() =>
            void (openAfter !== null
              ? navigate({ to: "/app/$appId", params: { appId: openAfter } })
              : navigate({ to: "/" }))
          }
        >
          바탕화면으로
        </Button>
      </CardFooter>
    </>
  );
}
