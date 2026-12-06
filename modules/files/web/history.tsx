import { apiRequest, useHost, type HostApi } from "@desk/module-sdk/web";
import {
  deletedVersionsSchema,
  shareAccessSchema,
  shareConfigSchema,
  shareCreatedSchema,
  shareLinkSchema,
  versionLabel,
  versionListSchema,
  versionTextSchema,
  type FileVersion,
  type ShareLink,
  type ShareStatus,
} from "@desk/shared";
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
import { Switch } from "@desk/ui/components/switch";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  HistoryIcon,
  LinkIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { formatBytes, previewKindOf } from "../shared/kinds.ts";
import { baseName, parentPath } from "../shared/paths.ts";

// 버전 히스토리 (T11.9)와 공유 링크 (T11.19) 화면. notes 버전 패널도 historyApi를 같이 쓴다.

const enc = encodeURIComponent;

export const historyApi = {
  versions: (path: string) =>
    apiRequest(`/api/versions?path=${enc(path)}`, { schema: versionListSchema }),
  deleted: () => apiRequest("/api/versions/deleted", { schema: deletedVersionsSchema }),
  text: (id: string) => apiRequest(`/api/versions/${id}/text`, { schema: versionTextSchema }),
  rawUrl: (id: string, download = false) =>
    `/api/versions/${id}/raw${download ? "?download=1" : ""}`,
  restore: (id: string, etag: string | null, asCopy = false) =>
    apiRequest(`/api/versions/${id}/restore`, {
      method: "POST",
      body: { etag, asCopy },
      schema: z.object({ path: z.string(), etag: z.string(), asCopy: z.boolean() }),
    }),
  setFolder: (path: string, disabled: boolean) =>
    apiRequest("/api/versions/folder", {
      method: "PUT",
      body: { path, disabled },
      schema: z.object({ disabledFolders: z.array(z.string()) }),
    }),
  shareConfig: () => apiRequest("/api/shares/config", { schema: shareConfigSchema }),
  shares: (path?: string) =>
    apiRequest(path === undefined ? "/api/shares" : `/api/shares?path=${enc(path)}`, {
      schema: z.object({ items: z.array(shareLinkSchema) }),
    }),
  createShare: (
    host: HostApi,
    body: {
      path: string;
      expiresAt: string;
      maxDownloads: number | null;
      password: string | null;
      note: string | null;
      notify: boolean;
    },
  ) =>
    host.withReauth(() =>
      apiRequest("/api/shares", { method: "POST", body, schema: shareCreatedSchema }),
    ),
  revokeShare: (id: string) =>
    apiRequest(`/api/shares/${id}`, {
      method: "DELETE",
      schema: z.object({ link: shareLinkSchema }),
    }),
  access: (id: string) => apiRequest(`/api/shares/${id}/access`, { schema: shareAccessSchema }),
};

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
}

const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "오늘", "어제", "2026. 12. 3." 처럼 날짜별로 묶는다 (T11.9: 날짜로 고르기) */
export function groupByDay<T>(
  items: T[],
  at: (x: T) => string,
  now = new Date(),
): Array<{ label: string; items: T[] }> {
  const today = day(now);
  const groups: Array<{ label: string; key: number; items: T[] }> = [];
  for (const it of items) {
    const k = day(new Date(at(it)));
    const label =
      k === today
        ? "오늘"
        : k === today - 86_400_000
          ? "어제"
          : new Date(k).toLocaleDateString("ko-KR", { dateStyle: "medium" });
    const last = groups.at(-1);
    if (last?.key === k) last.items.push(it);
    else groups.push({ label, key: k, items: [it] });
  }
  return groups;
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });

// ── 버전 목록 (파일 정보 보기 "버전" 탭, 삭제된 파일의 버전) ──

export function VersionsPanel({ path, onRestored }: { path: string; onRestored?: () => void }) {
  const host = useHost();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["versions", path], queryFn: () => historyApi.versions(path) });
  const [preview, setPreview] = useState<FileVersion | null>(null);
  const [confirm, setConfirm] = useState<{ v: FileVersion; asCopy: boolean } | null>(null);
  const restore = useMutation({
    mutationFn: (x: { v: FileVersion; asCopy: boolean }) =>
      historyApi.restore(x.v.id, x.asCopy ? null : (q.data?.current.etag ?? null), x.asCopy),
    onSuccess: (r) => {
      host.toast({
        title: r.asCopy ? "사본으로 복원했습니다" : "이 버전으로 되돌렸습니다",
        body: r.path,
        severity: "success",
      });
      void qc.invalidateQueries({ queryKey: ["versions"] });
      void qc.invalidateQueries({ queryKey: ["files", "list", parentPath(r.path)] });
      onRestored?.();
    },
    onError: (err) =>
      host.toast({ title: "복원하지 못했습니다", body: errText(err), severity: "error" }),
  });
  const groups = useMemo(() => groupByDay(q.data?.items ?? [], (v) => v.createdAt), [q.data]);

  if (q.isError) return <p className="text-sm text-destructive">{errText(q.error)}</p>;
  if (q.data === undefined) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  const d = q.data;
  return (
    <div className="flex min-h-0 flex-col gap-2" data-testid="versions-panel">
      {!d.tracked.ok && (
        <p className="flex items-center gap-1.5 rounded-md bg-muted px-2 py-1.5 text-xs text-muted-foreground">
          <ShieldAlertIcon className="size-3.5" /> 새 버전을 기록하지 않습니다: {d.tracked.reason}
        </p>
      )}
      {d.items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">저장된 버전이 없습니다</p>
      ) : (
        <div className="max-h-80 overflow-auto rounded-md border">
          {groups.map((g) => (
            <div key={g.label}>
              <p className="sticky top-0 border-b bg-muted/80 px-2 py-1 text-xs font-medium backdrop-blur">
                {g.label}
              </p>
              {g.items.map((v, i) => {
                const latest = g === groups[0] && i === 0 && d.current.exists;
                return (
                  <div
                    key={v.id}
                    className={cn(
                      "flex items-center gap-2 border-b px-2 py-1.5 text-sm last:border-0",
                      preview?.id === v.id && "bg-primary/10",
                    )}
                    data-testid="version-row"
                  >
                    <span className="w-16 shrink-0 text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                      {timeOf(v.updatedAt)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {versionLabel(v.source, v.phase)}
                      {latest && (
                        <Badge variant="secondary" className="ml-1.5">
                          현재
                        </Badge>
                      )}
                    </span>
                    <span className="w-16 text-right text-xs tabular-nums text-muted-foreground">
                      {formatBytes(v.size)}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="미리보기"
                      onClick={() => setPreview(preview?.id === v.id ? null : v)}
                    >
                      <EyeIcon />
                    </Button>
                    <Button size="icon-xs" variant="ghost" aria-label="다운로드" asChild>
                      <a href={historyApi.rawUrl(v.id, true)} download>
                        <DownloadIcon />
                      </a>
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="이 버전으로 복원"
                      disabled={latest || restore.isPending}
                      onClick={() => setConfirm({ v, asCopy: false })}
                    >
                      <RotateCcwIcon />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="사본으로 복원"
                      disabled={restore.isPending}
                      onClick={() => restore.mutate({ v, asCopy: true })}
                    >
                      <CopyIcon />
                    </Button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {preview !== null && <VersionPreview version={preview} />}
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 버전으로 되돌릴까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm !== null &&
                `${formatDateTime(confirm.v.updatedAt)} 버전으로 바꿉니다. 지금 내용은 버전으로 남아 다시 되돌릴 수 있습니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              data-testid="version-restore-confirm"
              onClick={() => {
                if (confirm !== null) restore.mutate(confirm);
                setConfirm(null);
              }}
            >
              복원
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function VersionPreview({ version }: { version: FileVersion }) {
  const kind = previewKindOf(baseName(version.path));
  const textLike = kind === "text" || kind === "code" || kind === "markdown";
  const text = useQuery({
    queryKey: ["versions", "text", version.id],
    queryFn: () => historyApi.text(version.id),
    enabled: textLike,
  });
  if (kind === "image")
    return (
      <img
        src={historyApi.rawUrl(version.id)}
        alt="버전 미리보기"
        className="max-h-60 self-center rounded border object-contain"
      />
    );
  if (!textLike)
    return (
      <p className="text-xs text-muted-foreground">
        이 형식은 미리보기를 지원하지 않습니다. 다운로드해서 확인하세요.
      </p>
    );
  return (
    <pre
      className="max-h-60 overflow-auto rounded-md border bg-background p-2 font-mono text-xs whitespace-pre-wrap"
      data-testid="version-preview"
    >
      {text.data === undefined
        ? "불러오는 중…"
        : text.data.binary
          ? "(바이너리 내용)"
          : `${text.data.text}${text.data.truncated ? "\n…(잘림)" : ""}`}
    </pre>
  );
}

export function VersionsDialog({ path, onClose }: { path: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl" data-testid="versions-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HistoryIcon className="size-5 text-primary" /> 버전 기록
          </DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">{path}</DialogDescription>
        </DialogHeader>
        <VersionsPanel path={path} />
      </DialogContent>
    </Dialog>
  );
}

// ── 삭제된 파일의 버전 (T11.8) ──

export function DeletedVersionsView() {
  const q = useQuery({ queryKey: ["versions", "deleted"], queryFn: historyApi.deleted });
  const [open, setOpen] = useState<string | null>(null);
  const items = q.data?.items ?? [];
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="deleted-versions-view">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm">
        <HistoryIcon className="size-4 text-primary" />
        <span className="font-medium">삭제된 파일의 버전</span>
        <span className="text-xs text-muted-foreground">
          지워지거나 SMB에서 옮겨진 파일의 버전입니다. 보존 기간이 끝날 때까지 남습니다.
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {items.length === 0 && !q.isPending && (
          <p className="p-8 text-center text-sm text-muted-foreground">
            삭제된 파일의 버전이 없습니다
          </p>
        )}
        {items.map((it) => (
          <div
            key={it.path}
            className="flex items-center gap-3 border-b px-3 py-2 text-sm"
            data-testid="deleted-version-row"
          >
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={it.path}>
              {it.path}
            </span>
            <span className="text-xs text-muted-foreground">버전 {it.count}개</span>
            <span className="w-36 text-xs text-muted-foreground">
              삭제 {formatDateTime(it.deletedAt)}
            </span>
            <span className="w-16 text-right text-xs tabular-nums text-muted-foreground">
              {formatBytes(it.size)}
            </span>
            <Button size="sm" variant="outline" onClick={() => setOpen(it.path)}>
              <HistoryIcon /> 버전 보기
            </Button>
          </div>
        ))}
      </div>
      {open !== null && <VersionsDialog path={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ── 공유 링크 (T11.19) ──

const STATUS_LABEL: Record<ShareStatus, string> = {
  active: "사용 중",
  expired: "만료",
  exhausted: "횟수 소진",
  revoked: "폐기",
};

function StatusBadge({ status }: { status: ShareStatus }) {
  return (
    <Badge
      variant={status === "active" ? "default" : status === "revoked" ? "destructive" : "outline"}
    >
      {STATUS_LABEL[status]}
    </Badge>
  );
}

function remaining(l: ShareLink): string {
  return l.maxDownloads === null
    ? `${l.downloadCount}회 받음`
    : `${l.downloadCount}/${l.maxDownloads}회`;
}

function AccessLog({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["shares", "access", id], queryFn: () => historyApi.access(id) });
  const label = {
    view: "열람",
    download: "다운로드",
    password_failed: "비밀번호 실패",
    denied: "거부",
  };
  if (q.data === undefined) return <p className="px-3 py-2 text-xs text-muted-foreground">…</p>;
  if (q.data.items.length === 0)
    return <p className="px-3 py-2 text-xs text-muted-foreground">접근 기록이 없습니다</p>;
  return (
    <div
      className="max-h-48 overflow-auto bg-muted/30 px-3 py-1 text-xs"
      data-testid="share-access-log"
    >
      {q.data.items.map((a) => (
        <div key={a.id} className="flex gap-3 py-0.5">
          <span className="w-36 shrink-0 tabular-nums">{formatDateTime(a.at)}</span>
          <span
            className={cn(
              "w-20 shrink-0",
              (a.result === "password_failed" || a.result === "denied") && "text-destructive",
            )}
          >
            {label[a.result]}
          </span>
          <span className="w-32 shrink-0 font-mono">{a.ip ?? "-"}</span>
          <span className="min-w-0 truncate text-muted-foreground" title={a.userAgent ?? ""}>
            {a.detail ?? a.userAgent ?? ""}
          </span>
        </div>
      ))}
    </div>
  );
}

function ShareRows({ items, showPath }: { items: ShareLink[]; showPath: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const [log, setLog] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => historyApi.revokeShare(id),
    onSuccess: () => {
      host.toast({ title: "링크를 폐기했습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["shares"] });
    },
    onError: (err) =>
      host.toast({ title: "폐기하지 못했습니다", body: errText(err), severity: "error" }),
  });
  return (
    <div className="divide-y">
      {items.map((l) => (
        <div key={l.id} data-testid="share-row">
          <div className="flex items-center gap-2 px-3 py-2 text-sm">
            <StatusBadge status={l.status} />
            <div className="min-w-0 flex-1">
              {showPath && (
                <p className="truncate font-mono text-xs" title={l.path}>
                  {l.kind === "dir" ? "📁 " : ""}
                  {l.path}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                만료 {formatDateTime(l.expiresAt)} · {remaining(l)}
                {l.hasPassword ? " · 비밀번호" : ""}
                {l.note !== null ? ` · ${l.note}` : ""}
                {l.lastAccessAt !== null ? ` · 마지막 접근 ${formatDateTime(l.lastAccessAt)}` : ""}
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setLog(log === l.id ? null : l.id)}
              aria-label="접근 기록"
            >
              <ScrollTextIcon /> 기록
            </Button>
            {l.status === "active" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => revoke.mutate(l.id)}
                disabled={revoke.isPending}
                data-testid="share-revoke"
              >
                <XIcon /> 폐기
              </Button>
            )}
          </div>
          {log === l.id && <AccessLog id={l.id} />}
        </div>
      ))}
    </div>
  );
}

export function SharesView() {
  const host = useHost();
  const q = useQuery({ queryKey: ["shares", "all"], queryFn: () => historyApi.shares() });
  const cfg = useQuery({ queryKey: ["shares", "config"], queryFn: historyApi.shareConfig });
  const items = q.data?.items ?? [];
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="shares-view">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm">
        <LinkIcon className="size-4 text-primary" />
        <span className="font-medium">공유 링크</span>
        {cfg.data?.enabled === false && (
          <span className="text-xs text-muted-foreground">공유 링크 기능이 꺼져 있습니다</span>
        )}
        <div className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => host.openApp("settings", { tab: "history" })}
        >
          설정
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {items.length === 0 && !q.isPending ? (
          <p className="p-8 text-center text-sm text-muted-foreground">
            만든 공유 링크가 없습니다. 파일이나 폴더의 메뉴에서 만듭니다.
          </p>
        ) : (
          <ShareRows items={items} showPath />
        )}
      </div>
    </div>
  );
}

const EXPIRY_CHOICES = [1, 3, 7, 14, 30, 90, 365];

export function ShareDialog({
  path,
  isDir,
  onClose,
}: {
  path: string;
  isDir: boolean;
  onClose: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["shares", "config"], queryFn: historyApi.shareConfig });
  const links = useQuery({
    queryKey: ["shares", "path", path],
    queryFn: () => historyApi.shares(path),
  });
  const [days, setDays] = useState<string | null>(null);
  const [max, setMax] = useState("");
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  const [notify, setNotify] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const c = cfg.data;
  const choices = EXPIRY_CHOICES.filter((d) => c === undefined || d <= c.maxExpiryDays);
  const chosen = days ?? String(c?.defaultExpiryDays ?? 7);

  const create = useMutation({
    mutationFn: () =>
      historyApi.createShare(host, {
        path,
        expiresAt: new Date(Date.now() + Number(chosen) * 86_400_000).toISOString(),
        maxDownloads: max.trim() === "" ? null : Number(max),
        password: password === "" ? null : password,
        note: note.trim() === "" ? null : note.trim(),
        notify,
      }),
    onSuccess: (r) => {
      setCreated(r.url);
      setPassword("");
      void qc.invalidateQueries({ queryKey: ["shares"] });
    },
    onError: (err) =>
      host.toast({ title: "링크를 만들지 못했습니다", body: errText(err), severity: "error" }),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="share-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LinkIcon className="size-5 text-primary" /> 공유 링크 만들기
          </DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">
            {isDir ? "📁 " : ""}
            {path}
          </DialogDescription>
        </DialogHeader>
        {c?.enabled === false ? (
          <div className="flex flex-col gap-3 text-sm">
            <p>공유 링크 기능이 꺼져 있습니다. 설정에서 본인 확인 후 켤 수 있습니다.</p>
            <Button
              className="self-start"
              variant="outline"
              onClick={() => host.openApp("settings", { tab: "history" })}
            >
              설정 열기
            </Button>
          </div>
        ) : created !== null ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium text-primary">링크를 만들었습니다</p>
            <div className="flex gap-2">
              <Input
                readOnly
                value={created}
                className="font-mono text-xs"
                data-testid="share-url"
              />
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(created)
                    .then(() => host.toast({ title: "링크를 복사했습니다", severity: "success" }))
                    .catch(() => host.toast({ title: "직접 복사하세요", severity: "warning" }))
                }
              >
                <CopyIcon /> 복사
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              이 주소는 지금 한 번만 보입니다. 서버에는 주소의 해시만 저장됩니다. 잃어버리면 새로
              만드세요.
            </p>
          </div>
        ) : (
          <form
            className="grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <Label>만료</Label>
            <Select value={chosen} onValueChange={setDays}>
              <SelectTrigger className="w-40" aria-label="만료">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {choices.map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d}일 뒤
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Label htmlFor="share-max">다운로드 횟수</Label>
            <Input
              id="share-max"
              type="number"
              min={1}
              placeholder="제한 없음"
              value={max}
              onChange={(e) => setMax(e.target.value)}
              className="w-40"
            />
            <Label htmlFor="share-pw">비밀번호</Label>
            <Input
              id="share-pw"
              type="password"
              autoComplete="new-password"
              placeholder="선택 (4자 이상)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Label htmlFor="share-note">메모</Label>
            <Input
              id="share-note"
              placeholder="나만 보는 메모 (받는 사람에게는 보이지 않음)"
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
            <Label htmlFor="share-notify">다운로드 알림</Label>
            <Switch id="share-notify" checked={notify} onCheckedChange={setNotify} />
            <p className="col-span-2 text-xs text-muted-foreground">
              링크를 가진 사람은 로그인 없이 {isDir ? "폴더 안의 파일을" : "이 파일을"} 받을 수
              있습니다. 만들 때 본인 확인을 합니다.
            </p>
            <DialogFooter className="col-span-2">
              <Button
                type="submit"
                disabled={create.isPending || (password !== "" && password.length < 4)}
              >
                <LinkIcon /> 링크 만들기
              </Button>
            </DialogFooter>
          </form>
        )}
        {(links.data?.items.length ?? 0) > 0 && (
          <div className="mt-2 rounded-md border" data-testid="share-dialog-links">
            <p className="border-b px-3 py-1.5 text-xs font-medium">이 항목의 링크</p>
            <div className="max-h-56 overflow-auto">
              <ShareRows items={links.data?.items ?? []} showPath={false} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
