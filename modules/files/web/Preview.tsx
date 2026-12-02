import { createCodeViewer } from "@desk/markdown/codemirror";
import { MarkdownView } from "@desk/markdown/render";
import { Button } from "@desk/ui/components/button";
import { Spinner } from "@desk/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ChevronLeftIcon, ChevronRightIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatBytes, previewKindOf } from "../shared/kinds.ts";
import { joinPath, parentPath } from "../shared/paths.ts";
import type { FileEntry } from "../shared/types.ts";
import { filesApi, rawUrl } from "./api.ts";
import { FileTypeIcon } from "./icons.tsx";

// 퀵룩/미리보기 (T2.20): 이미지, PDF(pdfjs-dist), 영상/음악, 텍스트/마크다운, 코드

export function Preview({ entry, compact = false }: { entry: FileEntry; compact?: boolean }) {
  const kind = previewKindOf(entry.name);
  if (entry.type === "dir" || entry.broken === true) return <NoPreview entry={entry} />;
  switch (kind) {
    case "image":
      return (
        <div className="flex h-full items-center justify-center bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:20px_20px] p-2">
          <img
            src={`${rawUrl(entry.path)}&v=${entry.mtime}`}
            alt={entry.name}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        </div>
      );
    case "video":
      return (
        <div className="flex h-full items-center justify-center bg-black">
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
          <video src={rawUrl(entry.path)} controls className="max-h-full max-w-full" />
        </div>
      );
    case "audio":
      return (
        <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
          <FileTypeIcon entry={entry} className="size-16" />
          <p className="text-sm font-medium">{entry.name}</p>
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
          <audio src={rawUrl(entry.path)} controls className="w-full max-w-md" />
        </div>
      );
    case "pdf":
      return <PdfView key={entry.path} path={entry.path} compact={compact} />;
    case "markdown":
    case "code":
    case "text":
      return <TextPreview entry={entry} kind={kind} />;
    default:
      return <NoPreview entry={entry} />;
  }
}

function NoPreview({ entry }: { entry: FileEntry }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <FileTypeIcon entry={entry} className="size-16" />
      <p className="text-sm font-medium break-all">{entry.name}</p>
      <p className="text-xs text-muted-foreground">
        {entry.type === "dir"
          ? "폴더"
          : `${formatBytes(entry.size)} · 미리보기를 지원하지 않는 형식`}
      </p>
    </div>
  );
}

function TextPreview({ entry, kind }: { entry: FileEntry; kind: "markdown" | "code" | "text" }) {
  const text = useQuery({
    queryKey: ["files", "text", entry.path, entry.mtime],
    queryFn: () => filesApi.text(entry.path),
  });
  if (text.isPending) return <Loading />;
  if (text.isError) return <p className="p-4 text-sm text-destructive">파일을 읽지 못했습니다</p>;
  const { text: body, truncated } = text.data;
  return (
    <div className="flex h-full flex-col">
      {truncated && (
        <p className="shrink-0 border-b bg-muted/60 px-3 py-1 text-xs text-muted-foreground">
          앞부분 1MB만 보여 줍니다
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {kind === "markdown" ? (
          <MarkdownView
            source={body}
            className="desk-markdown mx-auto max-w-3xl p-6 text-sm"
            resolveImage={(src, wiki) =>
              wiki || /^[a-z]+:/i.test(src)
                ? null
                : rawUrl(joinPath(parentPath(entry.path), src.replace(/^\.\//, "")))
            }
          />
        ) : kind === "code" ? (
          <CodeView text={body} filename={entry.name} />
        ) : (
          <pre className="p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">{body}</pre>
        )}
      </div>
    </div>
  );
}

function CodeView({ text, filename }: { text: string; filename: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current === null) return undefined;
    return createCodeViewer(ref.current, text, filename);
  }, [text, filename]);
  return <div ref={ref} className="h-full text-xs" />;
}

function Loading() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-6 text-primary" />
    </div>
  );
}

type PdfDoc = PDFDocumentProxy;

async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

function PdfView({ path, compact }: { path: string; compact: boolean }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(compact ? 0.8 : 1.2);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let alive = true;
    let task: { destroy: () => Promise<void> } | null = null;
    void loadPdfjs()
      .then((pdfjs) => {
        const t = pdfjs.getDocument({ url: rawUrl(path), withCredentials: true });
        task = t;
        if (!alive) void t.destroy();
        return t.promise;
      })
      .then((d) => {
        if (alive) setDoc(d);
      })
      .catch(() => {
        if (alive) setError("PDF를 열지 못했습니다");
      });
    return () => {
      alive = false;
      void task?.destroy();
    };
  }, [path]);

  useEffect(() => {
    if (doc === null || canvasRef.current === null) return undefined;
    let task: { cancel: () => void } | null = null;
    let alive = true;
    void doc.getPage(page).then((p) => {
      const canvas = canvasRef.current;
      if (!alive || canvas === null) return;
      const ratio = window.devicePixelRatio || 1;
      const viewport = p.getViewport({ scale: scale * ratio });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width / ratio}px`;
      canvas.style.height = `${viewport.height / ratio}px`;
      const t = p.render({ canvas, viewport });
      task = t;
      t.promise.catch(() => undefined);
    });
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [doc, page, scale]);

  if (error !== null) return <p className="p-4 text-sm text-destructive">{error}</p>;
  if (doc === null) return <Loading />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-center gap-1 border-b bg-muted/40 px-2 py-1 text-xs">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="이전 쪽"
          disabled={page <= 1}
          onClick={() => setPage((p) => p - 1)}
        >
          <ChevronLeftIcon />
        </Button>
        <span className="tabular-nums" data-testid="pdf-page">
          {page} / {doc.numPages}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="다음 쪽"
          disabled={page >= doc.numPages}
          onClick={() => setPage((p) => p + 1)}
        >
          <ChevronRightIcon />
        </Button>
        <span className="mx-2 h-4 w-px bg-border" />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="축소"
          onClick={() => setScale((s) => Math.max(0.4, s - 0.2))}
        >
          <ZoomOutIcon />
        </Button>
        <span className="w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="확대"
          onClick={() => setScale((s) => Math.min(4, s + 0.2))}
        >
          <ZoomInIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/30 p-3">
        <canvas ref={canvasRef} className="mx-auto bg-white shadow-md" data-testid="pdf-canvas" />
      </div>
    </div>
  );
}
