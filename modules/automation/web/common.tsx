import { ApiRequestError } from "@desk/module-sdk/web";
import {
  RUN_STATUS_LABEL,
  STEP_MODE_LABEL,
  type AutomationCatalog,
  type RunStatus,
  type StepMode,
  type StepPreview,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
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

export function formatCost(c: number | null): string {
  if (c === null) return "-";
  return c < 0.01 ? `$${c.toFixed(4)}` : `$${c.toFixed(2)}`;
}

export function ModeBadge({ mode }: { mode: StepMode | null }) {
  if (mode === null) return null;
  return (
    <Badge
      data-testid="mode-badge"
      data-mode={mode}
      variant="outline"
      className={cn(
        "text-[11px]",
        mode === "auto" && "border-emerald-400/60 text-emerald-600 dark:text-emerald-400",
        mode === "suggest" && "border-amber-400/70 text-amber-600 dark:text-amber-400",
        mode === "approve" && "border-destructive/60 text-destructive",
      )}
    >
      {STEP_MODE_LABEL[mode]}
    </Badge>
  );
}

const STATUS_TONE: Partial<Record<RunStatus, string>> = {
  completed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  failed: "bg-destructive/15 text-destructive",
  waiting_approval: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  waiting_agent: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  running: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  rejected: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
  skipped: "bg-muted text-muted-foreground",
};

export function StatusBadge({ status }: { status: RunStatus }) {
  return (
    <span
      data-testid="run-status"
      data-status={status}
      className={cn(
        "rounded px-1.5 py-0.5 text-[11px] font-medium",
        STATUS_TONE[status] ?? "bg-muted",
      )}
    >
      {RUN_STATUS_LABEL[status]}
    </span>
  );
}

export function PreviewBox({ preview }: { preview: StepPreview }) {
  return (
    <div className="mt-1.5 rounded-md border bg-muted/40 p-2 text-xs" data-testid="step-preview">
      <p className="font-medium">{preview.title}</p>
      {preview.summary !== undefined && <p className="text-muted-foreground">{preview.summary}</p>}
      {(preview.fields ?? []).length > 0 && (
        <dl className="mt-1 grid grid-cols-[8rem_1fr] gap-x-2 gap-y-0.5">
          {(preview.fields ?? []).map((f, i) => (
            <div key={i} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="break-all whitespace-pre-wrap">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {preview.diff !== undefined && preview.diff !== "" && (
        <pre className="mt-1 max-h-48 overflow-auto rounded bg-background p-1.5 text-[11px] whitespace-pre-wrap">
          {preview.diff}
        </pre>
      )}
    </div>
  );
}

export type CatalogAction = AutomationCatalog["actions"][number];
export type CatalogTrigger = AutomationCatalog["triggers"][number];

/** 화면 표시용 정책 계산 (실제 판단은 서버 decideMode) */
export function expectedMode(
  risk: CatalogAction["risk"],
  tool: string | null,
  allowlist: string[],
): StepMode {
  if (risk === "destructive" || risk === "external") return "approve";
  if (risk === "write") return tool !== null && allowlist.includes(tool) ? "auto" : "suggest";
  return "auto";
}

export const MODULE_LABEL: Record<string, string> = {
  automation: "기본",
  mail: "메일",
  files: "파일",
  notes: "메모",
  tasks: "할 일",
  calendar: "일정",
  kdeconnect: "폰",
};
