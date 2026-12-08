import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import {
  apiErrorSchema,
  archiveSummarySchema,
  backupSnapshotSchema,
  systemStatusSchema,
  type ArchiveSummary,
  type BackupSnapshot,
  type BackupTargetConfig,
} from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Button } from "@desk/ui/components/button";
import {
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Progress } from "@desk/ui/components/progress";
import { Spinner } from "@desk/ui/components/spinner";
import { Switch } from "@desk/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { CheckCircle2Icon, TriangleAlertIcon, XCircleIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";

// 설치 마법사 "백업에서 복원" (T14.10, ADR 054). 설정 토큰 세션으로만 부른다. 끝나면 서버가 다시 시작하고 로그인으로 간다.

const okSchema = z.object({ ok: z.boolean() });

function describe(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** XHR 업로드 (진행률) */
function upload(file: File, onProgress: (p: number) => void): Promise<ArchiveSummary> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/setup/restore/upload");
    xhr.setRequestHeader("content-type", "application/x-tar");
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    });
    xhr.addEventListener("error", () => reject(new Error("업로드 중 연결이 끊겼습니다")));
    xhr.addEventListener("load", () => {
      let json: unknown = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        // 아래에서 처리
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const p = archiveSummarySchema.safeParse(json);
        if (p.success) resolve(p.data);
        else reject(new Error("응답 형식 오류"));
      } else {
        const e = apiErrorSchema.safeParse(json);
        reject(new Error(e.success ? e.data.error.message : `업로드 실패 (${xhr.status})`));
      }
    });
    xhr.send(file);
  });
}

export function RestoreFlow({ onBack }: { onBack: () => void }) {
  const [source, setSource] = useState<"archive" | "repo">("archive");
  const [started, setStarted] = useState(false);
  if (started) return <RestoreProgress />;
  return (
    <>
      <CardHeader>
        <CardTitle>백업에서 복원</CardTitle>
        <CardDescription>
          이전 서버의 소유자 계정, 자격증명, 설정, 데이터를 그대로 가져옵니다. 끝나면 이 설치
          마법사는 잠깁니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Tabs value={source} onValueChange={(v) => setSource(v === "repo" ? "repo" : "archive")}>
          <TabsList>
            <TabsTrigger value="archive" data-testid="restore-source-archive">
              아카이브 파일
            </TabsTrigger>
            <TabsTrigger value="repo" data-testid="restore-source-repo">
              백업 저장소
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {source === "archive" ? (
          <ArchiveSource onStarted={() => setStarted(true)} />
        ) : (
          <RepoSource onStarted={() => setStarted(true)} />
        )}
      </CardContent>
      <CardFooter>
        <Button variant="ghost" onClick={onBack}>
          뒤로
        </Button>
      </CardFooter>
    </>
  );
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? (
        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-500" />
      ) : (
        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
      )}
      <span>{children}</span>
    </li>
  );
}

function Summary({ s }: { s: ArchiveSummary }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3" data-testid="restore-summary">
      <p className="text-sm">
        버전 <strong>{s.appVersion}</strong> · {new Date(s.createdAt).toLocaleString("ko-KR")} 백업
        {s.publicOrigin !== null && ` · ${s.publicOrigin}`}
      </p>
      <ul className="flex flex-col gap-1">
        <Check ok={s.compat.ok}>{s.compat.message}</Check>
        <Check ok={s.masterKey.ok}>{s.masterKey.message}</Check>
      </ul>
      {s.originChanged && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>공개 주소가 바뀝니다</AlertTitle>
          <AlertDescription>
            패스키는 주소({s.publicOrigin})에 묶여 있어 이 주소에서는 쓸 수 없습니다. 복원한 뒤 이전
            패스워드나 복구 코드로 로그인하고 패스키를 다시 등록하세요.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function ArchiveSource({ onStarted }: { onStarted: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [summary, setSummary] = useState<ArchiveSummary | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const doUpload = async () => {
    if (file === null) return;
    setBusy(true);
    setError(null);
    setSummary(null);
    try {
      setSummary(await upload(file, setProgress));
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  const start = async () => {
    if (summary === null) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/api/setup/restore/archive/start", {
        method: "POST",
        body: { jobId: summary.jobId, password },
        schema: okSchema,
      });
      onStarted();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="archive">아카이브 (desk-backup-*.tar)</Label>
        <Input
          id="archive"
          type="file"
          accept=".tar,application/x-tar"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          data-testid="restore-archive-file"
        />
        <p className="text-xs text-muted-foreground">
          이전 서버의 백업 앱 → 스냅샷 → 아카이브 내보내기로 만든 파일. 아주 크면 서버에서 CLI
          복원이 더 빠릅니다 (docs/backup.md).
        </p>
      </div>
      {progress !== null && <Progress value={progress} />}
      {summary === null ? (
        <Button
          className="self-start"
          disabled={file === null || busy}
          onClick={() => void doUpload()}
          data-testid="restore-upload"
        >
          {busy && <Spinner />} 올리고 확인
        </Button>
      ) : (
        <>
          <Summary s={summary} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="restore-pw">백업 암호</Label>
            <Input
              id="restore-pw"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError(null);
              }}
              data-testid="restore-password"
            />
          </div>
          <Button
            className="self-start"
            disabled={!summary.compat.ok || !summary.masterKey.ok || password.length < 8 || busy}
            onClick={() => void start()}
            data-testid="restore-start"
          >
            {busy && <Spinner />} 복원 시작
          </Button>
        </>
      )}
      {error !== null && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type Kind = BackupTargetConfig["kind"];

function RepoSource({ onStarted }: { onStarted: () => void }) {
  const [kind, setKind] = useState<Kind>("s3");
  const [v, setV] = useState({
    endpoint: "https://",
    bucket: "",
    prefix: "desk",
    region: "",
    pathStyle: true,
    accessKeyId: "",
    secretAccessKey: "",
    host: "",
    port: "22",
    user: "",
    path: "",
    privateKey: "",
    url: "https://",
    username: "",
    restPassword: "",
  });
  const [password, setPassword] = useState("");
  const [snaps, setSnaps] = useState<BackupSnapshot[] | null>(null);
  const [snap, setSnap] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v, val: string | boolean) => setV((p) => ({ ...p, [k]: val }));

  const body = () => {
    const config: BackupTargetConfig =
      kind === "s3"
        ? {
            kind,
            endpoint: v.endpoint.trim(),
            bucket: v.bucket.trim(),
            prefix: v.prefix.trim(),
            region: v.region.trim(),
            pathStyle: v.pathStyle,
            accessKeyId: v.accessKeyId.trim(),
          }
        : kind === "sftp"
          ? {
              kind,
              host: v.host.trim(),
              port: Number(v.port) || 22,
              user: v.user.trim(),
              path: v.path.trim(),
              knownHosts: "",
            }
          : kind === "rest"
            ? { kind, url: v.url.trim(), username: v.username }
            : { kind, path: v.path.trim() };
    return {
      config,
      secrets: {
        secretAccessKey: v.secretAccessKey,
        privateKey: v.privateKey,
        password: v.restPassword,
      },
      password,
    };
  };
  const list = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest("/api/setup/restore/repo/snapshots", {
        method: "POST",
        body: body(),
        schema: z.object({ items: z.array(backupSnapshotSchema) }),
      });
      setSnaps(r.items);
      setSnap(r.items[0]?.id ?? null);
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  const start = async () => {
    if (snap === null) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/api/setup/restore/repo/start", {
        method: "POST",
        body: { ...body(), snapshot: snap },
        schema: okSchema,
      });
      onStarted();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, k: keyof typeof v, type = "text", testId?: string) => (
    <div className="flex flex-col gap-1">
      <Label>{label}</Label>
      <Input
        type={type}
        autoComplete="off"
        value={String(v[k])}
        onChange={(e) => set(k, e.target.value)}
        {...(testId === undefined ? {} : { "data-testid": testId })}
      />
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1">
        {(["s3", "sftp", "local", "rest"] as const).map((k) => (
          <Button
            key={k}
            size="sm"
            variant={kind === k ? "default" : "outline"}
            onClick={() => setKind(k)}
          >
            {k === "s3"
              ? "S3 호환"
              : k === "sftp"
                ? "SFTP"
                : k === "local"
                  ? "로컬 디스크"
                  : "REST"}
          </Button>
        ))}
      </div>
      {kind === "s3" && (
        <div className="grid gap-2 sm:grid-cols-2">
          {field("엔드포인트", "endpoint", "text", "repo-endpoint")}
          {field("버킷", "bucket", "text", "repo-bucket")}
          {field("접두사", "prefix", "text", "repo-prefix")}
          {field("리전 (선택)", "region")}
          {field("액세스 키 ID", "accessKeyId", "text", "repo-access-key")}
          {field("시크릿 키", "secretAccessKey", "password", "repo-secret-key")}
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={v.pathStyle} onCheckedChange={(c) => set("pathStyle", c)} /> 경로 방식
            주소
          </label>
        </div>
      )}
      {kind === "sftp" && (
        <div className="grid gap-2 sm:grid-cols-2">
          {field("호스트", "host")}
          {field("포트", "port")}
          {field("사용자", "user")}
          {field("경로", "path")}
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label>개인 키</Label>
            <Textarea
              rows={4}
              className="font-mono text-xs"
              value={v.privateKey}
              onChange={(e) => set("privateKey", e.target.value)}
            />
          </div>
        </div>
      )}
      {kind === "local" && field("폴더 (BACKUP_LOCAL_DIR 아래)", "path")}
      {kind === "rest" && (
        <div className="grid gap-2 sm:grid-cols-2">
          {field("주소", "url")}
          {field("사용자 이름 (선택)", "username")}
          {field("암호 (선택)", "restPassword", "password")}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Label>백업 암호</Label>
        <Input
          type="password"
          autoComplete="off"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          data-testid="repo-password"
        />
      </div>
      <Button
        className="self-start"
        variant="outline"
        disabled={busy || password.length < 8}
        onClick={() => void list()}
        data-testid="repo-list"
      >
        {busy && <Spinner />} 스냅샷 보기
      </Button>
      {snaps !== null && (
        <ul className="max-h-56 overflow-auto rounded-md border" data-testid="repo-snapshots">
          {snaps.length === 0 && (
            <li className="p-2 text-sm text-muted-foreground">Desk 백업 스냅샷이 없습니다</li>
          )}
          {snaps.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={cn(
                  "w-full px-3 py-1.5 text-left text-sm hover:bg-accent",
                  snap === s.id && "bg-accent",
                )}
                onClick={() => setSnap(s.id)}
              >
                {new Date(s.time).toLocaleString("ko-KR")}{" "}
                <span className="text-xs text-muted-foreground">
                  {s.id.slice(0, 8)} {s.tags.filter((t) => t !== "desk").join(", ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {snaps !== null && snaps.length > 0 && (
        <Button
          className="self-start"
          disabled={busy || snap === null}
          onClick={() => void start()}
          data-testid="repo-start"
        >
          {busy && <Spinner />} 이 스냅샷으로 복원
        </Button>
      )}
      {error !== null && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** 복원 진행: 서버가 유지보수 모드 → 다시 시작 → 설치된 상태가 되면 로그인으로 */
function RestoreProgress() {
  const [message, setMessage] = useState("복원을 준비하는 중…");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stop = false;
    let sawMaintenance = false;
    const tick = async () => {
      try {
        const res = await fetch("/api/system/status", { cache: "no-store" });
        const s = systemStatusSchema.parse(await res.json());
        if (s.maintenance !== null) {
          sawMaintenance = true;
          setMessage(s.maintenance.message);
          setFailed(
            s.maintenance.message.includes("실패") ||
              s.maintenance.reason === "restore_interrupted",
          );
        } else if (s.installed) {
          window.location.assign("/login");
          return;
        } else if (sawMaintenance) {
          // 복원 전에 실패하면 유지보수 모드를 나와 설치 전 상태로 돌아온다
          setFailed(true);
          setMessage("복원하지 못했습니다. 서버 로그를 확인하고 다시 시도하세요");
        }
      } catch {
        setMessage("서버가 다시 시작하는 중…");
      }
      if (!stop) setTimeout(() => void tick(), 2000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, []);
  return (
    <>
      <CardHeader>
        <CardTitle>복원하는 중</CardTitle>
        <CardDescription>
          창을 닫아도 복원은 계속됩니다. 끝나면 로그인 화면으로 이동합니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-3 text-sm" data-testid="restore-progress">
        {!failed && <Spinner />}
        <span className={failed ? "text-destructive" : undefined}>{message}</span>
      </CardContent>
    </>
  );
}
