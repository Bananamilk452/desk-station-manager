import { useHost } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { Spinner } from "@desk/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, FolderOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { previewKindOf } from "../shared/kinds.ts";
import { baseName, parentPath } from "../shared/paths.ts";
import { filesApi, rawUrl } from "./api.ts";
import { Preview } from "./Preview.tsx";

// 내장 뷰어 창 (T2.21): 이미지/영상/PDF를 별도 창에서 연다. ←/→로 같은 폴더의 이웃 파일.

export function Viewer({ windowId, path: initial }: { windowId: string; path: string }) {
  const host = useHost();
  const [path, setPath] = useState(initial);
  const dir = parentPath(path);
  const list = useQuery({
    queryKey: ["files", "list", dir, false],
    queryFn: ({ signal }) => filesApi.list(dir, {}, signal),
  });
  const viewable = (list.data?.entries ?? []).filter(
    (e) => e.type === "file" && previewKindOf(e.name) !== "none",
  );
  const idx = viewable.findIndex((e) => e.path === path);
  const entry = viewable[idx];
  const prev = idx > 0 ? viewable[idx - 1] : undefined;
  const next = idx >= 0 ? viewable[idx + 1] : undefined;

  useEffect(() => {
    host.setWindowTitle(windowId, baseName(path));
  }, [host, windowId, path]);

  return (
    <div
      className="flex h-full min-h-0 flex-col outline-none"
      tabIndex={-1}
      data-viewer={windowId}
      data-testid="files-viewer"
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement) return;
        if (e.key === "ArrowLeft" && prev !== undefined) setPath(prev.path);
        if (e.key === "ArrowRight" && next !== undefined) setPath(next.path);
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="이전 파일"
          disabled={prev === undefined}
          onClick={() => prev && setPath(prev.path)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="다음 파일"
          disabled={next === undefined}
          onClick={() => next && setPath(next.path)}
        >
          <ChevronRightIcon />
        </Button>
        <p className="min-w-0 flex-1 truncate px-2 text-sm font-medium">{baseName(path)}</p>
        {viewable.length > 0 && idx >= 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {idx + 1} / {viewable.length}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="폴더 열기"
          onClick={() => host.openApp("files", { path: dir })}
        >
          <FolderOpenIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="다운로드" asChild>
          <a href={rawUrl(path, true)} download>
            <DownloadIcon />
          </a>
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {entry !== undefined ? (
          <Preview entry={entry} />
        ) : list.isPending ? (
          <div className="flex h-full items-center justify-center">
            <Spinner className="size-6 text-primary" />
          </div>
        ) : (
          <p className="p-6 text-sm text-muted-foreground">파일을 찾을 수 없습니다</p>
        )}
      </div>
    </div>
  );
}
