import { formatDateTime, groupByDay, historyApi } from "@desk/module-files/web/history";
import { useHost } from "@desk/module-sdk/web";
import { diffLines, sideBySide, versionLabel, type DiffOp } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { ToggleGroup, ToggleGroupItem } from "@desk/ui/components/toggle-group";
import { cn } from "@desk/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HistoryIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";

// 메모 버전 패널 (T11.10): 버전 목록(날짜별), 지금 내용과의 줄 단위 diff(inline/side-by-side), 복원.
// 복원은 먼저 저장한 뒤 서버의 지금 etag로 요청한다 (그사이 바뀌었으면 충돌로 실패한다).

const MAX_DIFF_CHARS = 400_000;

/** 줄 번호 (왼쪽 = 이 버전, 오른쪽 = 지금) */
function numbered(ops: DiffOp[]): Array<DiffOp & { la: string; lb: string }> {
  let a = 1;
  let b = 1;
  return ops.map((o) => ({
    ...o,
    la: o.kind === "+" ? "" : String(a++),
    lb: o.kind === "-" ? "" : String(b++),
  }));
}

function InlineDiff({ ops }: { ops: DiffOp[] }) {
  const rows = useMemo(() => numbered(ops), [ops]);
  return (
    <div className="font-mono text-xs leading-5" data-testid="note-diff-inline">
      {rows.map(({ la, lb, ...o }, i) => {
        return (
          <div
            key={i}
            className={cn(
              "flex",
              o.kind === "+" && "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
              o.kind === "-" && "bg-red-500/15 text-red-800 dark:text-red-300",
            )}
          >
            <span className="w-9 shrink-0 pr-1 text-right text-muted-foreground select-none">
              {la}
            </span>
            <span className="w-9 shrink-0 pr-1 text-right text-muted-foreground select-none">
              {lb}
            </span>
            <span className="w-4 shrink-0 select-none">{o.kind === " " ? "" : o.kind}</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">{o.line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

function cell(side: { no: number; text: string } | null, tone: string) {
  return (
    <div className={cn("flex min-w-0", side !== null && tone)}>
      <span className="w-9 shrink-0 pr-1 text-right text-muted-foreground select-none">
        {side?.no ?? ""}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">{side?.text ?? ""}</span>
    </div>
  );
}

function SideDiff({ ops }: { ops: DiffOp[] }) {
  const rows = useMemo(() => sideBySide(ops), [ops]);
  return (
    <div
      className="grid grid-cols-2 gap-x-2 font-mono text-xs leading-5"
      data-testid="note-diff-side"
    >
      <p className="border-b pb-1 font-sans text-[11px] font-medium text-muted-foreground">
        이 버전
      </p>
      <p className="border-b pb-1 font-sans text-[11px] font-medium text-muted-foreground">지금</p>
      {rows.map((r, i) => (
        <div key={i} className="contents">
          {cell(r.left, r.kind === "same" ? "" : "bg-red-500/15 text-red-800 dark:text-red-300")}
          {cell(
            r.right,
            r.kind === "same" ? "" : "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
          )}
        </div>
      ))}
    </div>
  );
}

export function NoteVersionsPanel({
  absPath,
  content,
  saveNow,
  onRestored,
  onClose,
}: {
  /** 파일 볼륨 경로 */
  absPath: string;
  /** 지금 편집기 내용 (diff의 오른쪽) */
  content: string;
  saveNow: () => Promise<void>;
  onRestored: () => void;
  onClose: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["versions", absPath],
    queryFn: () => historyApi.versions(absPath),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<"inline" | "side">("inline");
  const [busy, setBusy] = useState(false);
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const sel = items.find((v) => v.id === selected) ?? items[0];
  const text = useQuery({
    queryKey: ["versions", "text", sel?.id],
    queryFn: () => historyApi.text(sel?.id ?? ""),
    enabled: sel !== undefined,
  });
  const ops = useMemo(() => {
    const t = text.data;
    if (t === undefined || t.binary || t.text.length + content.length > MAX_DIFF_CHARS) return null;
    return diffLines(t.text, content);
  }, [text.data, content]);
  const changed = ops?.some((o) => o.kind !== " ") ?? false;
  const groups = useMemo(() => groupByDay(items, (v) => v.createdAt), [items]);

  const restore = async () => {
    if (sel === undefined) return;
    setBusy(true);
    try {
      await saveNow();
      const fresh = await historyApi.versions(absPath);
      await historyApi.restore(sel.id, fresh.current.etag);
      host.toast({
        title: "이 버전으로 되돌렸습니다",
        body: formatDateTime(sel.updatedAt),
        severity: "success",
      });
      void qc.invalidateQueries({ queryKey: ["versions", absPath] });
      onRestored();
    } catch (err) {
      host.toast({
        title: "복원하지 못했습니다",
        body: err instanceof Error ? err.message : String(err),
        severity: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex max-h-[55%] min-h-48 shrink-0 border-b" data-testid="note-versions">
      <div className="flex w-56 shrink-0 flex-col border-r">
        <div className="flex h-8 items-center gap-1.5 border-b px-2 text-xs font-medium">
          <HistoryIcon className="size-3.5 text-primary" /> 버전 기록
          <div className="flex-1" />
          <Button size="icon-xs" variant="ghost" aria-label="버전 기록 닫기" onClick={onClose}>
            <XIcon />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {list.data !== undefined && items.length === 0 && (
            <p className="p-3 text-xs text-muted-foreground">
              아직 버전이 없습니다. 저장하면 기록됩니다.
            </p>
          )}
          {groups.map((g) => (
            <div key={g.label}>
              <p className="sticky top-0 bg-muted/80 px-2 py-0.5 text-[11px] font-medium backdrop-blur">
                {g.label}
              </p>
              {g.items.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelected(v.id)}
                  className={cn(
                    "flex w-full items-center gap-2 px-2 py-1 text-left text-xs hover:bg-accent",
                    sel?.id === v.id && "bg-primary/15 font-medium",
                  )}
                  data-testid="note-version-row"
                >
                  <span className="w-16 shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
                    {new Date(v.updatedAt).toLocaleTimeString("ko-KR", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span className="truncate">{versionLabel(v.source, v.phase)}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-8 items-center gap-2 border-b px-2 text-xs">
          <span className="truncate text-muted-foreground">
            {sel === undefined ? "" : `${formatDateTime(sel.updatedAt)} 버전 ↔ 지금`}
          </span>
          <div className="flex-1" />
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={mode}
            onValueChange={(v) => {
              if (v === "inline" || v === "side") setMode(v);
            }}
            aria-label="diff 보기"
          >
            <ToggleGroupItem value="inline" className="h-6 px-2 text-xs">
              한 줄로
            </ToggleGroupItem>
            <ToggleGroupItem
              value="side"
              className="h-6 px-2 text-xs"
              data-testid="diff-side-toggle"
            >
              나란히
            </ToggleGroupItem>
          </ToggleGroup>
          <Button
            size="sm"
            className="h-6"
            disabled={sel === undefined || busy || !changed}
            onClick={() => void restore()}
            data-testid="note-version-restore"
          >
            <RotateCcwIcon /> 이 버전으로 복원
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {sel === undefined ? null : text.data === undefined ? (
            <p className="text-xs text-muted-foreground">불러오는 중…</p>
          ) : ops === null ? (
            <p className="text-xs text-muted-foreground">
              너무 크거나 텍스트가 아니어서 비교할 수 없습니다.
            </p>
          ) : !changed ? (
            <p className="text-xs text-muted-foreground">지금 내용과 같습니다.</p>
          ) : mode === "inline" ? (
            <InlineDiff ops={ops} />
          ) : (
            <SideDiff ops={ops} />
          )}
        </div>
      </div>
    </div>
  );
}
