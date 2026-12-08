import { ApiRequestError } from "@desk/module-sdk/web";
import type { BackupRun } from "@desk/shared";
import { cn } from "@desk/ui/lib/utils";

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function formatDate(iso: string | null): string {
  return iso === null
    ? "-"
    : new Date(iso).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "-";
  if (n >= 1024 ** 4) return `${(n / 1024 ** 4).toFixed(2)} TB`;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export const KIND_LABEL: Record<BackupRun["kind"], string> = {
  backup: "백업",
  forget: "보존 정리",
  check: "저장소 검사",
  restore: "일부 복원",
  export: "아카이브 내보내기",
  full_restore: "전체 복원",
};

export const TRIGGER_LABEL: Record<BackupRun["trigger"], string> = {
  schedule: "정기",
  manual: "수동",
  pre_restore: "복원 전",
  pre_upgrade: "업그레이드 전",
  cli: "CLI",
};

export const TARGET_KIND_LABEL = {
  s3: "S3 호환",
  sftp: "SFTP (NAS)",
  local: "로컬 디스크",
  rest: "restic REST",
} as const;

export const SOURCE_LABEL: Record<string, string> = {
  config: "설정(마스터 키 포함)",
  files: "파일",
  mail: "메일",
  dav: "캘린더/연락처",
  versions: "버전 기록",
  "terminal-home": "터미널 홈",
  "kdeconnect-state": "폰 연결 정보",
};

export function RunStatus({
  status,
  progress,
}: {
  status: BackupRun["status"];
  progress?: number | null;
}) {
  return (
    <span
      data-testid="backup-run-status"
      data-status={status}
      className={cn(
        "rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap",
        status === "ok" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
        status === "failed" && "bg-destructive/15 text-destructive",
        status === "running" && "bg-sky-500/15 text-sky-700 dark:text-sky-300",
      )}
    >
      {status === "ok"
        ? "성공"
        : status === "failed"
          ? "실패"
          : `진행 중${progress == null ? "" : ` ${progress}%`}`}
    </span>
  );
}
