import { useBackStep, useHost } from "@desk/module-sdk/web";
import type { BackupSnapshot } from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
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
import { RadioGroup, RadioGroupItem } from "@desk/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { backupApi } from "./api.ts";
import { errorMessage, formatBytes, formatDate } from "./common.tsx";

// 스냅샷 (T14.7, T14.8, T14.9): 파일 볼륨 탐색 → 일부 복원(/Restored/<날짜>/ 또는 원위치), 아카이브 내보내기, 전체 복원

export function SnapshotsTab({ narrow }: { narrow: boolean }) {
  const targets = useQuery({ queryKey: ["backup", "targets"], queryFn: backupApi.targets });
  const [targetId, setTargetId] = useState<string | null>(null);
  const tid = targetId ?? targets.data?.items[0]?.id ?? null;
  const snaps = useQuery({
    queryKey: ["backup", "snapshots", tid],
    queryFn: () => backupApi.snapshots(tid ?? ""),
    enabled: tid !== null,
  });
  const [snap, setSnap] = useState<BackupSnapshot | null>(null);
  // 좁은 화면 (모바일): 스냅샷 목록 → 탐색 한 화면씩, 뒤로 가기로 목록에 돌아온다
  const pane = !narrow ? "both" : snap === null ? "list" : "detail";
  useBackStep(narrow && snap !== null, () => setSnap(null));

  if ((targets.data?.items ?? []).length === 0)
    return <p className="p-4 text-sm text-muted-foreground">먼저 저장소를 등록하세요.</p>;

  return (
    <div className="flex h-full min-h-0" data-testid="backup-snapshots" data-pane={pane}>
      <aside
        className={cn(
          "flex shrink-0 flex-col",
          narrow ? "min-w-0 flex-1" : "w-72 border-r",
          pane === "detail" && "hidden",
        )}
      >
        <div className="p-2">
          <Select
            value={tid ?? ""}
            onValueChange={(v) => {
              setTargetId(v);
              setSnap(null);
            }}
          >
            <SelectTrigger className="w-full" data-testid="snapshot-target">
              <SelectValue placeholder="저장소" />
            </SelectTrigger>
            <SelectContent>
              {(targets.data?.items ?? []).map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <ul className="flex-1 overflow-auto" data-testid="snapshot-list">
          {snaps.isLoading && <li className="p-3 text-sm text-muted-foreground">불러오는 중…</li>}
          {snaps.error !== null && (
            <li className="p-3 text-sm text-destructive">{errorMessage(snaps.error)}</li>
          )}
          {snaps.data?.items.length === 0 && (
            <li className="p-3 text-sm text-muted-foreground">스냅샷이 없습니다</li>
          )}
          {(snaps.data?.items ?? []).map((s) => (
            <li key={s.id}>
              <button
                type="button"
                data-testid="snapshot-item"
                onClick={() => setSnap(s)}
                className={cn(
                  "flex w-full flex-col items-start gap-0.5 border-b px-3 py-2 text-left text-sm hover:bg-accent",
                  narrow && "min-h-14 py-2.5",
                  snap?.id === s.id && "bg-accent",
                )}
              >
                <span className="font-medium">{formatDate(s.time)}</span>
                <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                  {s.id.slice(0, 8)} · {formatBytes(s.totalBytes)}
                  {s.tags
                    .filter((t) => t !== "desk")
                    .map((t) => (
                      <Badge key={t} variant="outline" className="h-4 px-1 text-[10px]">
                        {t}
                      </Badge>
                    ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <section className={cn("min-h-0 min-w-0 flex-1 overflow-auto", pane === "list" && "hidden")}>
        {snap === null || tid === null ? (
          <p className="p-4 text-sm text-muted-foreground">스냅샷을 고르세요</p>
        ) : (
          <SnapshotBrowser
            key={`${tid}:${snap.id}`}
            targetId={tid}
            snap={snap}
            narrow={narrow}
            onBack={() => setSnap(null)}
          />
        )}
      </section>
    </div>
  );
}

function SnapshotBrowser({
  targetId,
  snap,
  narrow,
  onBack,
}: {
  targetId: string;
  snap: BackupSnapshot;
  narrow: boolean;
  onBack: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [dir, setDir] = useState("/");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [fullOpen, setFullOpen] = useState(false);
  const ls = useQuery({
    queryKey: ["backup", "ls", targetId, snap.id, dir],
    queryFn: () => backupApi.ls(targetId, snap.id, dir),
  });
  const parts = dir.split("/").filter(Boolean);
  const toggle = (p: string) =>
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const restore = useMutation({
    mutationFn: (mode: "restored" | "original") =>
      host.withReauth(() =>
        backupApi.restore(targetId, { snapshot: snap.id, paths: [...selected], mode }),
      ),
    onSuccess: () => {
      host.toast({
        title: "복원을 시작했습니다",
        body: "기록 탭에서 결과를 확인하세요",
        severity: "info",
      });
      setSelected(new Set());
      setRestoreOpen(false);
      void qc.invalidateQueries({ queryKey: ["backup"] });
    },
    onError: (err) =>
      host.toast({ title: "복원하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="snapshot-browser">
      <div className="flex flex-wrap items-center gap-2">
        {narrow && (
          <Button
            size="icon"
            variant="ghost"
            className="touch-target -ml-2"
            onClick={onBack}
            aria-label="스냅샷 목록"
            data-testid="snapshot-back"
          >
            <ChevronLeftIcon />
          </Button>
        )}
        <p className="text-sm">
          <span className="font-medium">{formatDate(snap.time)}</span>{" "}
          <span className="text-muted-foreground">
            {snap.id.slice(0, 8)} · 파일 {snap.totalFiles ?? "-"}개
          </span>
        </p>
        <div className={cn("ml-auto flex flex-wrap gap-1", narrow && "ml-0 w-full *:h-11 *:grow")}>
          <Button
            size="sm"
            disabled={selected.size === 0}
            onClick={() => setRestoreOpen(true)}
            data-testid="restore-selected"
          >
            <RotateCcwIcon /> 선택 {selected.size}개 꺼내기
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setExportOpen(true)}
            data-testid="export-open"
          >
            <ArchiveIcon /> 아카이브 내보내기
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-destructive"
            onClick={() => setFullOpen(true)}
            data-testid="full-restore-open"
          >
            전체 복원
          </Button>
        </div>
      </div>
      <nav className="flex flex-wrap items-center gap-0.5 text-sm" aria-label="경로">
        <button
          type="button"
          className={cn("rounded px-1 hover:bg-accent", narrow && "min-h-11 px-2")}
          onClick={() => setDir("/")}
        >
          파일
        </button>
        {parts.map((p, i) => (
          <span key={i} className="flex items-center">
            <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            <button
              type="button"
              className={cn("rounded px-1 hover:bg-accent", narrow && "min-h-11 px-2")}
              onClick={() => setDir(`/${parts.slice(0, i + 1).join("/")}`)}
            >
              {p}
            </button>
          </span>
        ))}
      </nav>
      <ul className="divide-y rounded-md border" data-testid="snapshot-entries">
        {ls.isLoading && <li className="p-3 text-sm text-muted-foreground">불러오는 중…</li>}
        {ls.error !== null && (
          <li className="p-3 text-sm text-destructive">{errorMessage(ls.error)}</li>
        )}
        {ls.data?.items.length === 0 && (
          <li className="p-3 text-sm text-muted-foreground">비어 있습니다</li>
        )}
        {(ls.data?.items ?? []).map((e) => (
          <li
            key={e.path}
            className={cn(
              "flex items-center gap-2 px-2 py-1.5 text-sm",
              narrow && "min-h-12 gap-3",
            )}
            data-testid="snapshot-entry"
          >
            <Checkbox
              checked={selected.has(e.path)}
              onCheckedChange={() => toggle(e.path)}
              aria-label={`${e.name} 고르기`}
              className={narrow ? "size-5" : undefined}
            />
            {e.type === "dir" ? (
              <button
                type="button"
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2 text-left hover:underline",
                  narrow && "self-stretch",
                )}
                onClick={() => setDir(e.path)}
              >
                <FolderIcon className="size-4 shrink-0 text-primary" />
                <span className="truncate">{e.name}</span>
              </button>
            ) : (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{e.name}</span>
              </span>
            )}
            <span className="shrink-0 text-xs text-muted-foreground">
              {e.type === "file" ? formatBytes(e.size) : ""}
            </span>
            <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
              {formatDate(e.mtime)}
            </span>
          </li>
        ))}
        {ls.data?.truncated === true && (
          <li className="p-2 text-xs text-muted-foreground">
            항목이 많아 2000개까지만 보여 줍니다
          </li>
        )}
      </ul>
      <p className="text-xs text-muted-foreground">
        메모나 파일 하나를 되돌릴 때는 버전 기록(파일 앱의 "버전 기록")이 더 빠릅니다.
      </p>

      <Dialog open={restoreOpen} onOpenChange={setRestoreOpen}>
        <RestoreDialog
          count={selected.size}
          pending={restore.isPending}
          onRestore={(m) => restore.mutate(m)}
          onCancel={() => setRestoreOpen(false)}
        />
      </Dialog>
      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <ExportDialog targetId={targetId} snapshot={snap.id} onDone={() => setExportOpen(false)} />
      </Dialog>
      <Dialog open={fullOpen} onOpenChange={setFullOpen}>
        <FullRestoreDialog targetId={targetId} snap={snap} onCancel={() => setFullOpen(false)} />
      </Dialog>
    </div>
  );
}

function RestoreDialog({
  count,
  pending,
  onRestore,
  onCancel,
}: {
  count: number;
  pending: boolean;
  onRestore: (mode: "restored" | "original") => void;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<"restored" | "original">("restored");
  return (
    <DialogContent data-testid="restore-dialog">
      <DialogHeader>
        <DialogTitle>{count}개 항목 꺼내기</DialogTitle>
        <DialogDescription>
          지금 있는 파일은 덮어쓰지 않습니다. 이름이 겹치면 번호를 붙입니다.
        </DialogDescription>
      </DialogHeader>
      <RadioGroup
        value={mode}
        onValueChange={(v) => setMode(v === "original" ? "original" : "restored")}
      >
        <label className="flex items-start gap-2 text-sm">
          <RadioGroupItem value="restored" />
          <span>
            <span className="font-medium">/Restored/&lt;날짜&gt;/ 폴더로 (기본)</span>
            <br />
            <span className="text-muted-foreground">
              원래 폴더 구조를 그대로 두고 따로 꺼냅니다
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <RadioGroupItem value="original" />
          <span>
            <span className="font-medium">원래 위치로</span>
            <br />
            <span className="text-muted-foreground">
              같은 이름이 있으면 `이름 (2)`처럼 따로 둡니다
            </span>
          </span>
        </label>
      </RadioGroup>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          취소
        </Button>
        <Button disabled={pending} onClick={() => onRestore(mode)} data-testid="restore-confirm">
          꺼내기
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function ExportDialog({
  targetId,
  snapshot,
  onDone,
}: {
  targetId: string;
  snapshot: string;
  onDone: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [dest, setDest] = useState<"download" | "files">("download");
  const [folder, setFolder] = useState("/Backups");
  const run = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        backupApi.exportArchive(targetId, {
          snapshot,
          destination: dest,
          ...(dest === "files" ? { folder } : {}),
        }),
      ),
    onSuccess: () => {
      host.toast({
        title: "아카이브를 만드는 중입니다",
        body: dest === "download" ? "다 되면 기록 탭에서 내려받습니다" : `${folder}에 저장합니다`,
        severity: "info",
      });
      void qc.invalidateQueries({ queryKey: ["backup"] });
      onDone();
    },
    onError: (err) =>
      host.toast({ title: "내보내지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <DialogContent data-testid="export-dialog">
      <DialogHeader>
        <DialogTitle>단일 아카이브 내보내기</DialogTitle>
        <DialogDescription>
          이 스냅샷 하나를 파일 하나(tar)로 만듭니다. 내용은 백업 암호로 암호화되어 있고, 새 서버의
          설치 마법사에서 "백업에서 복원"으로 쓸 수 있습니다.
        </DialogDescription>
      </DialogHeader>
      <RadioGroup value={dest} onValueChange={(v) => setDest(v === "files" ? "files" : "download")}>
        <label className="flex items-center gap-2 text-sm">
          <RadioGroupItem value="download" /> 내려받기
        </label>
        <label className="flex items-center gap-2 text-sm">
          <RadioGroupItem value="files" /> 파일 볼륨 폴더에 저장
        </label>
      </RadioGroup>
      {dest === "files" && (
        <div className="flex flex-col gap-1">
          <Label>폴더</Label>
          <Input value={folder} onChange={(e) => setFolder(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            파일 볼륨도 백업 대상이라 다음 백업에 아카이브가 함께 들어갑니다.
          </p>
        </div>
      )}
      <DialogFooter>
        <Button disabled={run.isPending} onClick={() => run.mutate()} data-testid="export-confirm">
          만들기
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function FullRestoreDialog({
  targetId,
  snap,
  onCancel,
}: {
  targetId: string;
  snap: BackupSnapshot;
  onCancel: () => void;
}) {
  const host = useHost();
  const [text, setText] = useState("");
  const start = useMutation({
    mutationFn: () => host.withReauth(() => backupApi.fullRestore(targetId, snap.id)),
    onSuccess: () => {
      window.location.assign("/maintenance");
    },
    onError: (err) =>
      host.toast({
        title: "복원을 시작하지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      }),
  });
  return (
    <DialogContent data-testid="full-restore-dialog">
      <DialogHeader>
        <DialogTitle>전체 복원</DialogTitle>
        <DialogDescription>
          {formatDate(snap.time)} 스냅샷으로 데이터베이스, 설정, 파일, 메일, 캘린더/연락처, 버전
          기록, 터미널 홈을 모두 되돌립니다.
        </DialogDescription>
      </DialogHeader>
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>그 뒤에 바뀐 내용은 사라집니다</AlertTitle>
        <AlertDescription>
          먼저 지금 상태를 같은 저장소에 자동으로 백업합니다(실패하면 복원하지 않습니다). 복원하는
          동안 유지보수 모드가 되고, 끝나면 서버가 다시 시작합니다. 다시 로그인해야 합니다.
        </AlertDescription>
      </Alert>
      <div className="flex flex-col gap-1">
        <Label htmlFor="full-confirm">계속하려면 &quot;복원&quot;을 입력하세요</Label>
        <Input
          id="full-confirm"
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid="full-restore-text"
        />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          취소
        </Button>
        <Button
          variant="destructive"
          disabled={text !== "복원" || start.isPending}
          onClick={() => start.mutate()}
          data-testid="full-restore-confirm"
        >
          전체 복원 시작
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
