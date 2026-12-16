import { Button } from "@desk/ui/components/button";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  XIcon,
} from "lucide-react";
import { useEffect } from "react";
import { formatBytes } from "../shared/kinds.ts";
import type { FileEntry } from "../shared/types.ts";
import { Preview } from "./Preview.tsx";

// 퀵룩 (T2.17 Space, T2.20). 창 안을 덮는 패널이라 다른 창을 가리지 않는다. ←/→로 이웃 파일, Space/Esc로 닫기.

export function QuickLook({
  entry,
  siblings,
  onClose,
  onNavigate,
  onOpen,
  onDownload,
}: {
  entry: FileEntry;
  siblings: FileEntry[];
  onClose: () => void;
  onNavigate: (path: string) => void;
  /** 없으면 "열기" 버튼을 숨긴다 */
  onOpen?: () => void;
  onDownload: () => void;
}) {
  const files = siblings.filter((s) => s.type === "file");
  const idx = files.findIndex((f) => f.path === entry.path);
  const prev = idx > 0 ? files[idx - 1] : undefined;
  const next = idx >= 0 && idx < files.length - 1 ? files[idx + 1] : undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowLeft" && prev !== undefined) {
        e.preventDefault();
        onNavigate(prev.path);
      } else if (e.key === "ArrowRight" && next !== undefined) {
        e.preventDefault();
        onNavigate(next.path);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, onNavigate, prev, next]);

  return (
    <div
      className="absolute inset-0 z-30 flex flex-col bg-background/95 backdrop-blur-sm"
      role="dialog"
      aria-label={`퀵룩: ${entry.name}`}
      data-testid="quicklook"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="이전 파일"
          disabled={prev === undefined}
          onClick={() => prev && onNavigate(prev.path)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="다음 파일"
          disabled={next === undefined}
          onClick={() => next && onNavigate(next.path)}
        >
          <ChevronRightIcon />
        </Button>
        <p className="min-w-0 flex-1 truncate px-2 text-sm font-medium">
          {entry.name}{" "}
          <span className="text-xs font-normal text-muted-foreground">
            {formatBytes(entry.size)}
          </span>
        </p>
        {onOpen !== undefined && (
          <Button variant="ghost" size="sm" onClick={onOpen}>
            <ExternalLinkIcon /> 열기
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="다운로드" onClick={onDownload}>
          <DownloadIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="퀵룩 닫기" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <Preview entry={entry} />
      </div>
    </div>
  );
}
