import { useHost } from "@desk/module-sdk/web";
import {
  BACKUP_TARGET_KINDS,
  type BackupTarget,
  type BackupTargetConfig,
  type BackupTargetKind,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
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
import { Switch } from "@desk/ui/components/switch";
import { Textarea } from "@desk/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@desk/ui/components/toggle-group";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlugIcon, PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { backupApi } from "./api.ts";
import { errorMessage, formatDate, TARGET_KIND_LABEL } from "./common.tsx";

// 저장소 등록 (T14.3) 🔒: 등록/변경/삭제는 재인증. 자격증명 칸은 비워 두면 저장된 값을 그대로 쓴다.

const TEST_LABEL = {
  ok: "연결됨",
  missing: "새 저장소 (첫 백업 때 만든다)",
  wrong_password: "암호가 다름",
  locked: "잠김",
  error: "오류",
} as const;

export function TargetsTab({ narrow }: { narrow: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const targets = useQuery({ queryKey: ["backup", "targets"], queryFn: backupApi.targets });
  const [edit, setEdit] = useState<BackupTarget | "new" | null>(null);
  const test = useMutation({
    mutationFn: (id: string) => backupApi.testTarget(id),
    onSuccess: (r) => {
      host.toast({
        title: TEST_LABEL[r.state],
        body: r.message,
        severity: r.state === "ok" || r.state === "missing" ? "success" : "error",
      });
      void qc.invalidateQueries({ queryKey: ["backup"] });
    },
    onError: (err) =>
      host.toast({ title: "연결하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => host.withReauth(() => backupApi.deleteTarget(id)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["backup"] }),
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  return (
    <div className={cn("flex flex-col gap-3", narrow ? "p-3" : "p-4")} data-testid="backup-targets">
      <div
        className={cn(
          "flex items-center justify-between",
          narrow && "flex-col items-stretch gap-2",
        )}
      >
        <p className="text-sm text-muted-foreground">
          백업을 보낼 저장소. 켜진 저장소마다 차례로 백업합니다. 저장소를 지워도 저장소 안의 백업은
          남습니다.
        </p>
        <Button
          size="sm"
          className={narrow ? "h-11" : undefined}
          onClick={() => setEdit("new")}
          data-testid="backup-target-add"
        >
          <PlusIcon /> 저장소 추가
        </Button>
      </div>
      {(targets.data?.items ?? []).length === 0 && (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          등록한 저장소가 없습니다. S3 호환 클라우드(Backblaze B2, Cloudflare R2, MinIO 등),
          NAS(SFTP), 별도 디스크, restic REST 서버를 쓸 수 있습니다.
        </p>
      )}
      {(targets.data?.items ?? []).map((t) => (
        <Card key={t.id} data-testid="backup-target">
          <CardHeader
            className={cn(
              "flex flex-row items-center justify-between gap-2",
              narrow && "flex-col items-stretch",
            )}
          >
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              {t.name}
              <Badge variant="outline">{TARGET_KIND_LABEL[t.kind]}</Badge>
              {!t.enabled && <Badge variant="secondary">꺼짐</Badge>}
            </CardTitle>
            <div className={cn("flex gap-1", narrow && "*:h-11 *:flex-1")}>
              <Button
                size="sm"
                variant="outline"
                onClick={() => test.mutate(t.id)}
                disabled={test.isPending}
                data-testid="backup-target-test"
              >
                <PlugIcon /> 연결 확인
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEdit(t)}>
                편집
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                onClick={() => {
                  if (
                    window.confirm(
                      `저장소 "${t.name}"를 목록에서 지울까요? 저장소 안의 백업은 지우지 않습니다.`,
                    )
                  )
                    remove.mutate(t.id);
                }}
              >
                삭제
              </Button>
            </div>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            <p className="break-all">{describe(t.config)}</p>
            <p className="text-xs">
              {t.lastTestState === null
                ? "연결을 확인하지 않았습니다"
                : `${TEST_LABEL[t.lastTestState]} · ${formatDate(t.lastTestAt)}`}
              {t.initializedAt !== null && ` · 저장소 생성 ${formatDate(t.initializedAt)}`}
            </p>
          </CardContent>
        </Card>
      ))}
      {edit !== null && (
        <TargetDialog target={edit === "new" ? null : edit} onClose={() => setEdit(null)} />
      )}
    </div>
  );
}

function describe(c: BackupTargetConfig): string {
  if (c.kind === "s3")
    return `${c.endpoint} · ${c.bucket}${c.prefix === "" ? "" : `/${c.prefix}`}${c.region === "" ? "" : ` · ${c.region}`}`;
  if (c.kind === "sftp") return `${c.user}@${c.host}:${c.port} ${c.path}`;
  if (c.kind === "local") return `로컬 디스크: ${c.path}`;
  return c.url;
}

type Form = {
  name: string;
  enabled: boolean;
  kind: BackupTargetKind;
  endpoint: string;
  bucket: string;
  prefix: string;
  region: string;
  pathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  host: string;
  port: string;
  user: string;
  path: string;
  knownHosts: string;
  privateKey: string;
  url: string;
  username: string;
  password: string;
};

function formOf(t: BackupTarget | null): Form {
  const f: Form = {
    name: t?.name ?? "",
    enabled: t?.enabled ?? true,
    kind: t?.kind ?? "s3",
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
    knownHosts: "",
    privateKey: "",
    url: "https://",
    username: "",
    password: "",
  };
  const c = t?.config;
  if (c?.kind === "s3")
    Object.assign(f, {
      endpoint: c.endpoint,
      bucket: c.bucket,
      prefix: c.prefix,
      region: c.region,
      pathStyle: c.pathStyle,
      accessKeyId: c.accessKeyId,
    });
  if (c?.kind === "sftp")
    Object.assign(f, {
      host: c.host,
      port: String(c.port),
      user: c.user,
      path: c.path,
      knownHosts: c.knownHosts,
    });
  if (c?.kind === "local") f.path = c.path;
  if (c?.kind === "rest") Object.assign(f, { url: c.url, username: c.username });
  return f;
}

function configOf(f: Form): BackupTargetConfig {
  if (f.kind === "s3")
    return {
      kind: "s3",
      endpoint: f.endpoint.trim(),
      bucket: f.bucket.trim(),
      prefix: f.prefix.trim(),
      region: f.region.trim(),
      pathStyle: f.pathStyle,
      accessKeyId: f.accessKeyId.trim(),
    };
  if (f.kind === "sftp")
    return {
      kind: "sftp",
      host: f.host.trim(),
      port: Number(f.port) || 22,
      user: f.user.trim(),
      path: f.path.trim(),
      knownHosts: f.knownHosts,
    };
  if (f.kind === "local") return { kind: "local", path: f.path.trim() };
  return { kind: "rest", url: f.url.trim(), username: f.username };
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <Label>{label}</Label>
      {children}
      {hint !== undefined && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function TargetDialog({ target, onClose }: { target: BackupTarget | null; onClose: () => void }) {
  const host = useHost();
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(() => formOf(target));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(),
        enabled: f.enabled,
        config: configOf(f),
        secrets: {
          ...(f.secretAccessKey === "" ? {} : { secretAccessKey: f.secretAccessKey }),
          ...(f.privateKey === "" ? {} : { privateKey: f.privateKey }),
          ...(f.password === "" ? {} : { password: f.password }),
        },
      };
      return host.withReauth(() =>
        target === null ? backupApi.createTarget(body) : backupApi.updateTarget(target.id, body),
      );
    },
    onSuccess: () => {
      host.toast({ title: "저장소를 저장했습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["backup"] });
      onClose();
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const saved = target?.secrets;
  const keep = "(저장됨 - 비우면 그대로)";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-auto sm:max-w-lg"
        data-testid="backup-target-dialog"
      >
        <DialogHeader>
          <DialogTitle>{target === null ? "저장소 추가" : "저장소 편집"}</DialogTitle>
          <DialogDescription>
            자격증명은 서버에 암호화해 저장하고 다시 보여 주지 않습니다.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Field label="이름">
            <Input
              value={f.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="예: Backblaze B2"
              data-testid="target-name"
            />
          </Field>
          {target === null && (
            <Field label="종류">
              <ToggleGroup
                type="single"
                variant="outline"
                className="flex-wrap"
                value={f.kind}
                onValueChange={(v) => {
                  const k = BACKUP_TARGET_KINDS.find((x) => x === v);
                  if (k !== undefined) set("kind", k);
                }}
              >
                {BACKUP_TARGET_KINDS.map((k) => (
                  <ToggleGroupItem key={k} value={k} data-testid={`target-kind-${k}`}>
                    {TARGET_KIND_LABEL[k]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
          )}
          {f.kind === "s3" && (
            <>
              <Field
                label="엔드포인트"
                hint="예: https://s3.us-west-004.backblazeb2.com, https://<계정>.r2.cloudflarestorage.com"
              >
                <Input
                  value={f.endpoint}
                  onChange={(e) => set("endpoint", e.target.value)}
                  data-testid="target-endpoint"
                />
              </Field>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="버킷">
                  <Input
                    value={f.bucket}
                    onChange={(e) => set("bucket", e.target.value)}
                    data-testid="target-bucket"
                  />
                </Field>
                <Field label="접두사(폴더)">
                  <Input
                    value={f.prefix}
                    onChange={(e) => set("prefix", e.target.value)}
                    data-testid="target-prefix"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="리전 (선택)">
                  <Input
                    value={f.region}
                    onChange={(e) => set("region", e.target.value)}
                    placeholder="us-east-1"
                    data-testid="target-region"
                  />
                </Field>
                <label className="flex items-end gap-2 text-sm sm:pb-2">
                  <Switch checked={f.pathStyle} onCheckedChange={(c) => set("pathStyle", c)} /> 경로
                  방식 주소 (MinIO 등)
                </label>
              </div>
              <Field label="액세스 키 ID">
                <Input
                  value={f.accessKeyId}
                  onChange={(e) => set("accessKeyId", e.target.value)}
                  autoComplete="off"
                  data-testid="target-access-key"
                />
              </Field>
              <Field label="시크릿 키">
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={f.secretAccessKey}
                  placeholder={saved?.secretAccessKey === true ? keep : ""}
                  onChange={(e) => set("secretAccessKey", e.target.value)}
                  data-testid="target-secret-key"
                />
              </Field>
            </>
          )}
          {f.kind === "sftp" && (
            <>
              <div className="grid grid-cols-[1fr_5rem] gap-2 sm:grid-cols-[1fr_6rem]">
                <Field label="호스트">
                  <Input value={f.host} onChange={(e) => set("host", e.target.value)} />
                </Field>
                <Field label="포트">
                  <Input
                    value={f.port}
                    inputMode="numeric"
                    onChange={(e) => set("port", e.target.value)}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="사용자">
                  <Input value={f.user} onChange={(e) => set("user", e.target.value)} />
                </Field>
                <Field label="경로" hint="/로 시작하면 절대 경로, 아니면 홈 기준">
                  <Input
                    value={f.path}
                    onChange={(e) => set("path", e.target.value)}
                    placeholder="backups/desk"
                  />
                </Field>
              </div>
              <Field
                label="개인 키 (OpenSSH, 암호 없는 키)"
                hint="NAS의 authorized_keys에 공개 키를 넣으세요"
              >
                <Textarea
                  rows={4}
                  className="font-mono text-xs"
                  value={f.privateKey}
                  placeholder={
                    saved?.privateKey === true ? keep : "-----BEGIN OPENSSH PRIVATE KEY-----"
                  }
                  onChange={(e) => set("privateKey", e.target.value)}
                />
              </Field>
              <Field label="known_hosts 줄 (선택)" hint="비우면 처음 접속한 호스트 키를 기억합니다">
                <Textarea
                  rows={2}
                  className="font-mono text-xs"
                  value={f.knownHosts}
                  onChange={(e) => set("knownHosts", e.target.value)}
                />
              </Field>
            </>
          )}
          {f.kind === "local" && (
            <Field
              label="폴더"
              hint="backup 컨테이너의 로컬 저장소 루트(.env의 BACKUP_LOCAL_DIR, 별도 디스크 마운트) 아래 폴더"
            >
              <Input
                value={f.path}
                onChange={(e) => set("path", e.target.value)}
                placeholder="desk"
                data-testid="target-path"
              />
            </Field>
          )}
          {f.kind === "rest" && (
            <>
              <Field label="주소" hint="예: https://backup.example.com:8000/desk/">
                <Input value={f.url} onChange={(e) => set("url", e.target.value)} />
              </Field>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="사용자 이름 (선택)">
                  <Input value={f.username} onChange={(e) => set("username", e.target.value)} />
                </Field>
                <Field label="암호 (선택)">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={f.password}
                    placeholder={saved?.password === true ? keep : ""}
                    onChange={(e) => set("password", e.target.value)}
                  />
                </Field>
              </div>
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={f.enabled} onCheckedChange={(c) => set("enabled", c)} /> 정기 백업에
            사용
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button
            disabled={f.name.trim() === "" || save.isPending}
            onClick={() => save.mutate()}
            data-testid="target-save"
          >
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
