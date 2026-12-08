import { createMarkdownEditor, type MarkdownEditorHandle } from "@desk/markdown/codemirror";
import {
  AiActionMenu,
  useAiAllowed,
  useAiRun,
  type AiRunRequest,
} from "@desk/module-ai-actions/web/AiActions";
import {
  AiBlockedIcon,
  pathPolicy,
  toggleAiPolicy,
  useAiPolicies,
} from "@desk/module-ai-actions/web/AiPolicies";
import { CreateTaskDialog, LinkedTasks, useLinkedTasks } from "@desk/module-tasks/web/LinkedTasks";
import { newNotePathFor, resolveWikilink, splitFrontmatter } from "@desk/markdown/parse";
import { MarkdownView } from "@desk/markdown/render";
import {
  useBackStep,
  useDeskDropTarget,
  useHost,
  useNarrow,
  useRefreshHandler,
  type AppProps,
  type DeskDragPayload,
} from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Input } from "@desk/ui/components/input";
import { ToggleGroup, ToggleGroupItem } from "@desk/ui/components/toggle-group";
import { cn } from "@desk/ui/lib/utils";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  DownloadIcon,
  EyeIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  HashIcon,
  HistoryIcon,
  LinkIcon,
  ListPlusIcon,
  LoaderIcon,
  MoreHorizontalIcon,
  NetworkIcon,
  PanelRightIcon,
  PencilIcon,
  SearchIcon,
  Columns2Icon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import type { NoteIndex } from "../shared/types.ts";
import { notesApi, rawUrl, toAbs, toVaultRel } from "./api.ts";
import { buildGraph, buildTree, stripRelative, tagCounts, type TreeFolder } from "./graph.ts";
import { GraphView } from "./GraphView.tsx";
import { NoteAiPanel } from "./NoteAi.tsx";
import { NoteVersionsPanel } from "./NoteVersions.tsx";
import { useNote, type SaveStatus } from "./useNote.ts";

// 메모 앱 (SPEC 7.2, T2.24~T2.33)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

export default function NotesApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Notes {...props} />
    </QueryClientProvider>
  );
}

type Mode = "edit" | "split" | "preview";
const INDEX_KEY = ["notes", "index"] as const;
const changedSchema = z.object({
  paths: z.array(z.object({ path: z.string(), event: z.string() })),
});

function Notes({ windowId, params }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const [rootRef, narrow] = useNarrow();
  const index = useQuery({ queryKey: INDEX_KEY, queryFn: notesApi.index });
  const vault = index.data?.vault ?? "/Notes";
  const [picked, setCurrent] = useState<string | null>(null);
  // 고른 메모가 없으면 첫 메모를 보여 준다
  const current =
    picked ?? (params["path"] === undefined ? (index.data?.notes[0]?.path ?? null) : null);
  const [mode, setMode] = useState<Mode>(() =>
    localStorage.getItem("desk.notes.mode") === "edit"
      ? "edit"
      : localStorage.getItem("desk.notes.mode") === "preview"
        ? "preview"
        : "split",
  );
  const [showGraph, setShowGraph] = useState(false);
  const [showSide, setShowSide] = useState(true);
  const [filterTag, setFilterTag] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const note = useNote(current);
  const editorRef = useRef<MarkdownEditorHandle | null>(null);

  const graph = useMemo(
    () => (index.data === undefined ? null : buildGraph(index.data)),
    [index.data],
  );
  const tree = useMemo(
    () => (index.data === undefined ? null : buildTree(index.data, filterTag, query)),
    [index.data, filterTag, query],
  );

  // 파일 관리자 등에서 { path }로 열기 (T2.21)
  const [lastParam, setLastParam] = useState<string | undefined>(undefined);
  if (index.data !== undefined && params["path"] !== lastParam) {
    setLastParam(params["path"]);
    if (params["path"] !== undefined) setCurrent(toVaultRel(vault, params["path"]));
  }
  useEffect(() => {
    host.setWindowTitle(
      windowId,
      current === null
        ? "메모"
        : (current.split("/").pop() ?? current).replace(/\.(md|markdown)$/i, ""),
    );
  }, [host, windowId, current]);

  // 외부(SMB, 다른 창) 수정 감지 (T2.30)
  useEffect(() => {
    return host.events.subscribe("files", "changed", (raw) => {
      const parsed = changedSchema.safeParse(raw);
      if (!parsed.success) return;
      const touched = parsed.data.paths.filter(
        (p) => p.path === vault || p.path.startsWith(`${vault}/`),
      );
      if (touched.length > 0) void qc.invalidateQueries({ queryKey: INDEX_KEY });
      if (current === null) return;
      const abs = toAbs(vault, current);
      if (!parsed.data.paths.some((p) => p.path === abs)) return;
      void note.store.onDiskChanged().then((r) => {
        if (r === "reloaded")
          host.toast({ title: "다른 곳에서 바뀐 내용을 불러왔습니다", body: current });
        if (r === "conflict")
          host.toast({
            title: "다른 곳에서 이 메모를 수정했습니다",
            body: "저장하기 전에 어느 쪽을 남길지 고르세요",
            severity: "warning",
          });
      });
    });
  }, [host, qc, vault, current, note.store]);

  // 저장 후 색인 갱신 (제목/링크/태그)
  const lastStatus = useRef<SaveStatus>(note.status);
  useEffect(() => {
    if (lastStatus.current === "saving" && note.status === "saved")
      void qc.invalidateQueries({ queryKey: INDEX_KEY });
    lastStatus.current = note.status;
  }, [note.status, qc]);

  const files = useMemo(() => index.data?.files ?? [], [index.data]);

  const openNote = useCallback(
    async (rel: string) => {
      await note.store.saveNow();
      setCurrent(rel);
      setShowGraph(false);
    },
    [note.store],
  );

  /** 위키링크 이동 (T2.26): 있으면 열고, 없으면 새 메모를 만든다 */
  const followLink = useCallback(
    async (target: string) => {
      const from = current ?? undefined;
      const resolved = resolveWikilink(stripRelative(target, from ?? ""), files, from);
      if (resolved !== null) {
        if (/\.(md|markdown)$/i.test(resolved)) await openNote(resolved);
        else host.openApp("files", { view: toAbs(vault, resolved) });
        return;
      }
      const rel = newNotePathFor(target);
      try {
        await notesApi.save(rel, `# ${target.split("/").pop() ?? target}\n\n`, null);
        await qc.invalidateQueries({ queryKey: INDEX_KEY });
        await openNote(rel);
        host.toast({ title: "새 메모를 만들었습니다", body: rel, severity: "success" });
      } catch (err) {
        host.toast({
          title: "메모를 만들지 못했습니다",
          body: err instanceof Error ? err.message : String(err),
          severity: "error",
        });
      }
    },
    [current, files, host, openNote, qc, vault],
  );

  const newNote = async (dir: string) => {
    const base = dir === "" ? "" : `${dir}/`;
    let n = 1;
    while (fileExists(files, `${base}새 메모${n === 1 ? "" : ` ${n}`}.md`)) n++;
    const rel = `${base}새 메모${n === 1 ? "" : ` ${n}`}.md`;
    try {
      await notesApi.save(rel, "# 새 메모\n\n", null);
      await qc.invalidateQueries({ queryKey: INDEX_KEY });
      await openNote(rel);
    } catch (err) {
      host.toast({
        title: "메모를 만들지 못했습니다",
        body: err instanceof Error ? err.message : String(err),
        severity: "error",
      });
    }
  };

  const newFolder = async (dir: string) => {
    try {
      await notesApi.mkdir(
        toAbs(vault, dir === "" ? "" : dir).replace(/\/$/, "") || vault,
        `새 폴더 ${Date.now().toString(36).slice(-4)}`,
      );
      await qc.invalidateQueries({ queryKey: INDEX_KEY });
    } catch (err) {
      host.toast({
        title: "폴더를 만들지 못했습니다",
        body: err instanceof Error ? err.message : String(err),
        severity: "error",
      });
    }
  };

  const removeNote = async (rel: string) => {
    try {
      await notesApi.trash([toAbs(vault, rel)]);
      if (current === rel) setCurrent(null);
      host.toast({ title: "메모를 휴지통으로 옮겼습니다", body: rel });
      setTimeout(() => void qc.invalidateQueries({ queryKey: INDEX_KEY }), 400);
    } catch (err) {
      host.toast({
        title: "삭제하지 못했습니다",
        body: err instanceof Error ? err.message : String(err),
        severity: "error",
      });
    }
  };

  // 이미지 붙여넣기 (T2.28)
  const onPasteFile = useCallback(
    async (file: File) => {
      try {
        const r = await notesApi.attach(file);
        void qc.invalidateQueries({ queryKey: INDEX_KEY });
        return r.markdown;
      } catch (err) {
        host.toast({
          title: "이미지를 붙여넣지 못했습니다",
          body: err instanceof Error ? err.message : String(err),
          severity: "error",
        });
        return null;
      }
    },
    [host, qc],
  );

  // 파일 창에서 끌어 온 항목을 링크로 넣기 (T2.19)
  const editorWrapRef = useRef<HTMLDivElement>(null);
  const dropOver = useDeskDropTarget(editorWrapRef, {
    accepts: (p: DeskDragPayload) => current !== null && p.items.length > 0,
    onDrop: (p: DeskDragPayload) => {
      const text = p.items
        .map((it) => {
          const rel = toVaultRel(vault, it.path);
          const inVault = !rel.startsWith("/");
          if (it.isDir) return `[${it.name}](${encodeURI(it.path)})`;
          const isImage = /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(it.name);
          if (inVault) return `${isImage ? "!" : ""}[[${rel.replace(/\.(md|markdown)$/i, "")}]]`;
          return `${isImage ? "!" : ""}[${it.name}](${encodeURI(it.path)})`;
        })
        .join("\n");
      editorRef.current?.insert(text);
      host.toast({ title: `${p.items.length}개 항목을 링크로 넣었습니다` });
    },
  });

  const fm = useMemo(() => splitFrontmatter(note.content), [note.content]);
  const currentMeta = index.data?.notes.find((n) => n.path === current);

  // T10.20: AI 액션 (실행 전에 저장해서 서버가 최신 내용을 읽게 한다), T10.5: 연결된 할 일
  const currentAbs = current === null ? null : toAbs(vault, current);
  const ai = useAiRun();
  const aiAllowed = useAiAllowed(currentAbs === null ? null : { kind: "note", id: currentAbs });
  const linked = useLinkedTasks("note", currentAbs);
  const [creatingTask, setCreatingTask] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [aiFor, setAiFor] = useState<string | null>(null);
  if (aiFor !== current) {
    setAiFor(current);
    ai.reset();
  }
  const runAi = (req: AiRunRequest) => {
    void note.store.saveNow().then(() => ai.start(req));
  };

  // 좁은 화면 (T13.6): 메모 목록 → 메모 한 화면씩. 나란히 보기 대신 편집/미리보기 중 하나, 옆 패널은 숨긴다
  const noteOpen = picked !== null || showGraph;
  const pane = !narrow ? "all" : noteOpen ? "note" : "list";
  const viewMode: Mode = narrow && mode === "split" ? "preview" : mode;
  useBackStep(narrow && picked !== null && !showGraph, () => {
    void note.store.saveNow();
    setCurrent(null);
  });
  useBackStep(narrow && showGraph, () => setShowGraph(false));
  useRefreshHandler(windowId, () => qc.invalidateQueries({ queryKey: INDEX_KEY }));

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0"
      data-testid="notes-app"
      data-narrow={narrow}
      data-pane={pane}
    >
      <NoteSidebar
        className={cn(narrow && "w-full border-r-0", narrow && pane !== "list" && "hidden")}
        index={index.data}
        tree={tree}
        current={current}
        filterTag={filterTag}
        query={query}
        setQuery={setQuery}
        setFilterTag={setFilterTag}
        onOpen={(p) => void openNote(p)}
        onNewNote={(d) => void newNote(d)}
        onNewFolder={(d) => void newFolder(d)}
        onDelete={(p) => void removeNote(p)}
        showGraph={showGraph}
        onToggleGraph={() => setShowGraph((g) => !g)}
      />
      <div className={cn("flex min-w-0 flex-1 flex-col", narrow && pane !== "note" && "hidden")}>
        <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <p className="min-w-0 flex-1 truncate text-sm font-medium" data-testid="note-path">
            {showGraph ? "그래프" : (current ?? "메모를 고르세요")}
          </p>
          {!showGraph && current !== null && <StatusBadge status={note.status} />}
          {!showGraph && (
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={viewMode}
              onValueChange={(v) => {
                if (v === "edit" || v === "split" || v === "preview") {
                  setMode(v);
                  localStorage.setItem("desk.notes.mode", v);
                }
              }}
              aria-label="보기"
            >
              <ToggleGroupItem value="edit" aria-label="편집">
                <PencilIcon />
              </ToggleGroupItem>
              {!narrow && (
                <ToggleGroupItem value="split" aria-label="나란히">
                  <Columns2Icon />
                </ToggleGroupItem>
              )}
              <ToggleGroupItem value="preview" aria-label="미리보기">
                <EyeIcon />
              </ToggleGroupItem>
            </ToggleGroup>
          )}
          {!showGraph && current !== null && currentAbs !== null && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="할 일로 만들기"
                title="할 일로 만들기"
                onClick={() => setCreatingTask(true)}
                data-testid="note-create-task"
              >
                <ListPlusIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="버전 기록"
                title="버전 기록"
                aria-pressed={showVersions}
                onClick={() => setShowVersions((v) => !v)}
                data-testid="note-versions-toggle"
              >
                <HistoryIcon />
              </Button>
              <AiActionMenu
                kind="note"
                allowed={aiAllowed}
                onRun={(actionId, options) =>
                  runAi({ actionId, target: { kind: "note", id: currentAbs }, options })
                }
              />
            </>
          )}
          {!showGraph && current !== null && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="내보내기">
                  <DownloadIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {(["docx", "pdf"] as const).map((format) => (
                  <DropdownMenuItem
                    key={format}
                    onSelect={() => {
                      void notesApi
                        .exportNote(current, format)
                        .then((r) =>
                          host.toast({
                            title: `${format.toUpperCase()}로 내보냈습니다`,
                            body: r.path,
                            severity: "success",
                          }),
                        )
                        .catch((err: unknown) =>
                          host.toast({
                            title: "내보내지 못했습니다",
                            body: err instanceof Error ? err.message : String(err),
                            severity: "error",
                          }),
                        );
                    }}
                  >
                    {format === "docx" ? "Word(DOCX)로 내보내기" : "PDF로 내보내기"}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {!narrow && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="옆 패널"
              aria-pressed={showSide}
              onClick={() => setShowSide((s) => !s)}
            >
              <PanelRightIcon />
            </Button>
          )}
        </div>
        {!showGraph && linked.items.length > 0 && (
          <LinkedTasks items={linked.items} className="shrink-0 border-b px-3 py-1.5" />
        )}
        {!showGraph && showVersions && current !== null && currentAbs !== null && (
          <NoteVersionsPanel
            key={currentAbs}
            absPath={currentAbs}
            content={note.content}
            saveNow={() => note.store.saveNow()}
            onRestored={() => void note.store.reloadFromDisk()}
            onClose={() => setShowVersions(false)}
          />
        )}
        {!showGraph && current !== null && currentAbs !== null && (
          <NoteAiPanel
            ai={ai.state}
            rel={current}
            absPath={currentAbs}
            content={note.content}
            onApplied={() => void note.store.reloadFromDisk()}
            onRun={runAi}
            onClose={ai.reset}
          />
        )}
        {creatingTask && current !== null && currentAbs !== null && (
          <CreateTaskDialog
            kind="note"
            target={currentAbs}
            defaultTitle={currentMeta?.title ?? current.replace(/\.(md|markdown)$/i, "")}
            onClose={() => setCreatingTask(false)}
            onCreated={() => linked.reload()}
          />
        )}
        {note.externalChange && !showGraph && (
          <div
            className="flex shrink-0 items-center gap-2 border-b bg-amber-500/10 px-3 py-2 text-sm"
            role="alert"
            data-testid="conflict-banner"
          >
            <AlertTriangleIcon className="size-4 text-amber-600" />
            <span className="flex-1">
              다른 곳(SMB, 다른 창)에서 이 메모가 바뀌었습니다. 어느 쪽을 남길까요?
            </span>
            <Button size="sm" variant="outline" onClick={() => void note.store.reloadFromDisk()}>
              바뀐 내용 불러오기
            </Button>
            <Button size="sm" onClick={() => void note.store.overwriteDisk()}>
              내 내용으로 덮어쓰기
            </Button>
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          <div className="relative min-w-0 flex-1">
            {showGraph && index.data !== undefined && graph !== null ? (
              <GraphView
                index={index.data}
                graph={graph}
                current={current}
                onOpen={(p) => void openNote(p)}
              />
            ) : current === null ? (
              <EmptyNotes onNew={() => void newNote("")} />
            ) : note.status === "error" && note.content === "" ? (
              <p className="p-6 text-sm text-destructive">{note.error}</p>
            ) : (
              <div className="flex h-full min-h-0">
                {viewMode !== "preview" && (
                  <div
                    ref={editorWrapRef}
                    className={cn(
                      "relative min-w-0 flex-1",
                      viewMode === "split" && "border-r",
                      dropOver && "ring-2 ring-primary ring-inset",
                    )}
                    data-testid="note-editor"
                  >
                    {note.path === current && note.status !== "loading" && (
                      <Editor
                        key={current}
                        initial={note.content}
                        value={note.content}
                        onChange={(v) => note.store.setContent(v)}
                        onSave={() => void note.store.saveNow()}
                        onPasteFile={onPasteFile}
                        noteNames={() =>
                          (index.data?.notes ?? []).map((n) =>
                            n.path.replace(/\.(md|markdown)$/i, ""),
                          )
                        }
                        handleRef={editorRef}
                      />
                    )}
                  </div>
                )}
                {viewMode !== "edit" && (
                  <div className="min-w-0 flex-1 overflow-y-auto" data-testid="note-preview">
                    <FrontmatterTable data={fm.data} error={fm.error} />
                    <MarkdownView
                      source={note.content}
                      className="desk-markdown mx-auto max-w-3xl px-6 py-4 text-[15px]"
                      onWikilink={(t) => void followLink(t)}
                      onLocalLink={(href) => {
                        if (href.startsWith("/")) {
                          const app = host.appForFile(href);
                          host.openApp(
                            app ?? "files",
                            app === null ? { view: href } : { path: href },
                          );
                        } else void followLink(href);
                      }}
                      resolveImage={(src, wiki) => {
                        const from = current ?? "";
                        if (wiki) {
                          const hit = resolveWikilink(src, files, from);
                          return hit === null ? null : rawUrl(toAbs(vault, hit));
                        }
                        if (src.startsWith("/")) return rawUrl(src);
                        return rawUrl(
                          toAbs(vault, stripRelative(src.startsWith(".") ? src : `./${src}`, from)),
                        );
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
          {showSide && !narrow && index.data !== undefined && graph !== null && (
            <SidePanel
              current={current}
              meta={currentMeta}
              graph={graph}
              index={index.data}
              onOpen={(p) => void openNote(p)}
              onTag={(t) => setFilterTag(t)}
              onCreate={(t) => void followLink(t)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function fileExists(files: string[], p: string): boolean {
  return files.some((f) => f.toLowerCase() === p.toLowerCase());
}

function StatusBadge({ status }: { status: SaveStatus }) {
  const map: Record<SaveStatus, { label: string; icon: React.ReactNode; cls: string }> = {
    loading: { label: "여는 중", icon: <LoaderIcon className="size-3 animate-spin" />, cls: "" },
    saved: { label: "저장됨", icon: <CheckIcon className="size-3" />, cls: "text-emerald-600" },
    dirty: { label: "수정됨", icon: <CircleDotIcon className="size-3" />, cls: "text-amber-600" },
    saving: { label: "저장 중", icon: <LoaderIcon className="size-3 animate-spin" />, cls: "" },
    conflict: {
      label: "충돌",
      icon: <AlertTriangleIcon className="size-3" />,
      cls: "text-destructive",
    },
    error: {
      label: "저장 실패",
      icon: <AlertTriangleIcon className="size-3" />,
      cls: "text-destructive",
    },
  };
  const s = map[status];
  return (
    <span
      className={cn("flex items-center gap-1 text-xs text-muted-foreground", s.cls)}
      data-testid="save-status"
      data-status={status}
    >
      {s.icon}
      {s.label}
    </span>
  );
}

function Editor({
  initial,
  value,
  onChange,
  onSave,
  onPasteFile,
  noteNames,
  handleRef,
}: {
  initial: string;
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onPasteFile: (f: File) => Promise<string | null>;
  noteNames: () => string[];
  handleRef: React.RefObject<MarkdownEditorHandle | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // 처음 내용은 메모를 바꿀 때(key)만 쓴다
  const [initialDoc] = useState(initial);
  const cbs = useRef({ onChange, onSave, onPasteFile, noteNames });
  useEffect(() => {
    cbs.current = { onChange, onSave, onPasteFile, noteNames };
  });
  useEffect(() => {
    if (ref.current === null) return undefined;
    const h = createMarkdownEditor({
      parent: ref.current,
      doc: initialDoc,
      onChange: (v) => cbs.current.onChange(v),
      onSave: () => cbs.current.onSave(),
      onPasteFile: (f) => cbs.current.onPasteFile(f),
      noteNames: () => cbs.current.noteNames(),
      placeholder: "마크다운으로 적으세요. [[ 로 다른 메모를 연결합니다.",
    });
    handleRef.current = h;
    return () => {
      h.destroy();
      handleRef.current = null;
    };
  }, [initialDoc, handleRef]);
  // 외부에서 내용이 바뀌면(다시 불러오기) 에디터에 반영
  useEffect(() => {
    handleRef.current?.setDoc(value);
  }, [value, handleRef]);
  return <div ref={ref} className="h-full overflow-hidden" />;
}

function FrontmatterTable({
  data,
  error,
}: {
  data: Record<string, unknown> | null;
  error: string | null;
}) {
  if (error !== null) {
    return (
      <p
        className="mx-auto mt-3 max-w-3xl rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive"
        data-testid="frontmatter-error"
      >
        프론트매터 오류: {error}
      </p>
    );
  }
  if (data === null || Object.keys(data).length === 0) return null;
  return (
    <div className="mx-auto mt-4 max-w-3xl px-6" data-testid="frontmatter">
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 rounded-lg border bg-muted/30 p-3 text-xs">
        {Object.entries(data).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-medium text-muted-foreground">{k}</dt>
            <dd className="flex flex-wrap gap-1">
              {Array.isArray(v) ? (
                v.map((x, i) => (
                  <Badge key={i} variant="secondary">
                    {String(x)}
                  </Badge>
                ))
              ) : (
                <span>{formatValue(v)}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function formatValue(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && v !== null) return JSON.stringify(v);
  return String(v);
}

function EmptyNotes({ onNew }: { onNew: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      <FileTextIcon className="size-10 text-primary/60" />
      <p>왼쪽에서 메모를 고르거나 새로 만드세요</p>
      <Button size="sm" onClick={onNew}>
        <FilePlusIcon /> 새 메모
      </Button>
    </div>
  );
}

function NoteSidebar(props: {
  index: NoteIndex | undefined;
  tree: TreeFolder | null;
  current: string | null;
  filterTag: string | null;
  query: string;
  setQuery: (q: string) => void;
  setFilterTag: (t: string | null) => void;
  onOpen: (p: string) => void;
  onNewNote: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onDelete: (p: string) => void;
  showGraph: boolean;
  onToggleGraph: () => void;
  className?: string;
}) {
  const tags = props.index === undefined ? [] : tagCounts(props.index);
  return (
    <nav
      className={cn("flex w-60 shrink-0 flex-col border-r bg-sidebar/70", props.className)}
      aria-label="메모 목록"
    >
      <div className="flex items-center gap-1 border-b p-2">
        <div className="relative flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={props.query}
            onChange={(e) => props.setQuery(e.target.value)}
            placeholder="메모 찾기"
            aria-label="메모 찾기"
            className="h-8 pl-7 text-xs"
          />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="새 메모"
          onClick={() => props.onNewNote("")}
        >
          <FilePlusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="새 폴더"
          onClick={() => props.onNewFolder("")}
        >
          <FolderPlusIcon />
        </Button>
      </div>
      <NoteTree
        {...props}
        partial={props.index?.partial === true}
        vault={props.index?.vault ?? "/Notes"}
      />
      <div className="border-t p-2">
        <Button
          variant={props.showGraph ? "secondary" : "ghost"}
          size="sm"
          className="w-full justify-start"
          onClick={props.onToggleGraph}
          data-testid="graph-toggle"
        >
          <NetworkIcon /> 그래프 보기
        </Button>
        {tags.length > 0 && (
          <div
            className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-y-auto"
            aria-label="태그"
            data-testid="tag-list"
          >
            {tags.map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => props.setFilterTag(props.filterTag === t.tag ? null : t.tag)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs hover:bg-accent",
                  props.filterTag === t.tag && "border-primary bg-primary/15 text-primary",
                )}
              >
                #{t.tag} <span className="text-muted-foreground">{t.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </nav>
  );
}

// 메모 트리 (T9.2): 메모가 수천 개여도 보이는 행만 그린다
const TREE_ROW = 28;

type TreeRow =
  | { kind: "folder"; depth: number; folder: TreeFolder; expanded: boolean }
  | { kind: "note"; depth: number; note: TreeFolder["notes"][number] };

/** 펼침 상태를 반영해 트리를 행 목록으로 편다. 검색/태그 필터 중이거나 현재 메모의 상위 폴더는 항상 펼친다 */
function flattenTree(
  root: TreeFolder,
  collapsed: ReadonlySet<string>,
  forceAll: boolean,
  current: string | null,
): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (folder: TreeFolder, depth: number) => {
    if (folder.path !== "") {
      const expanded =
        forceAll ||
        !collapsed.has(folder.path) ||
        (current !== null && current.startsWith(`${folder.path}/`));
      rows.push({ kind: "folder", depth, folder, expanded });
      if (!expanded) return;
    }
    for (const f of folder.folders) walk(f, depth + 1);
    for (const note of folder.notes) rows.push({ kind: "note", depth, note });
  };
  walk(root, 0);
  return rows;
}

function NoteTree({
  tree,
  current,
  onOpen,
  onNewNote,
  onDelete,
  query,
  filterTag,
  setFilterTag,
  partial,
  vault,
}: {
  vault: string;
  tree: TreeFolder | null;
  current: string | null;
  onOpen: (p: string) => void;
  onNewNote: (dir: string) => void;
  onDelete: (p: string) => void;
  query: string;
  filterTag: string | null;
  setFilterTag: (t: string | null) => void;
  partial: boolean;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const host = useHost();
  // T10.22: 폴더 메뉴의 AI 처리 금지
  const policies = useAiPolicies();
  const folderPolicy = (rel: string) => pathPolicy(policies.items, toAbs(vault, rel));
  const forceAll = query !== "" || filterTag !== null;
  const rows = useMemo(
    () => (tree === null ? [] : flattenTree(tree, collapsed, forceAll, current)),
    [tree, collapsed, forceAll, current],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // 태그 필터 버튼이 목록 위에 있으므로 그만큼을 scrollMargin으로 준다
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    setMargin(listRef.current?.offsetTop ?? 0);
  }, [filterTag]);
  // React Compiler를 쓰지 않으므로 useVirtualizer의 메모이제이션 경고는 해당 없다
  // oxlint-disable-next-line react/incompatible-library
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => TREE_ROW,
    overscan: 12,
    scrollMargin: margin,
  });
  const toggle = (path: string, expanded: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (expanded) next.add(path);
      else next.delete(path);
      return next;
    });

  return (
    <div
      ref={scrollRef}
      className="relative min-h-0 flex-1 overflow-y-auto p-1 text-sm"
      role="tree"
    >
      {filterTag !== null && (
        <button
          type="button"
          className="mb-1 flex w-full items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs text-primary"
          onClick={() => setFilterTag(null)}
        >
          <HashIcon className="size-3" /> {filterTag} <span className="ml-auto">✕</span>
        </button>
      )}
      <div ref={listRef} className="relative" style={{ height: virt.getTotalSize() }}>
        {virt.getVirtualItems().map((v) => {
          const row = rows[v.index];
          if (row === undefined) return null;
          const top = v.start - virt.options.scrollMargin;
          if (row.kind === "folder") {
            const { folder, expanded, depth } = row;
            return (
              <div
                key={`d:${folder.path}`}
                className="group absolute right-0 left-0 flex h-7 items-center gap-1 rounded-md pr-1 hover:bg-sidebar-accent/70"
                style={{ top, paddingLeft: depth * 12 - 8 }}
                role="treeitem"
                aria-level={depth}
                aria-expanded={expanded}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-1"
                  onClick={() => toggle(folder.path, expanded)}
                >
                  <ChevronRightIcon
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform",
                      expanded && "rotate-90",
                    )}
                  />
                  <FolderIcon className="size-4 shrink-0 fill-primary/20 text-primary" />
                  <span className="truncate">{folder.name}</span>
                  {folderPolicy(folder.path) !== undefined && <AiBlockedIcon />}
                </button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="opacity-0 group-hover:opacity-100"
                  aria-label={`${folder.name}에 새 메모`}
                  onClick={() => onNewNote(folder.path)}
                >
                  <FilePlusIcon />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100"
                      aria-label={`${folder.name} 메뉴`}
                    >
                      <MoreHorizontalIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuCheckboxItem
                      checked={folderPolicy(folder.path) !== undefined}
                      data-testid="note-folder-ai-toggle"
                      onSelect={() =>
                        void toggleAiPolicy(
                          host,
                          { kind: "path", target: toAbs(vault, folder.path) },
                          folderPolicy(folder.path),
                        )
                      }
                    >
                      AI 처리 금지 (하위 폴더 포함)
                    </DropdownMenuCheckboxItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          }
          const { note: n, depth } = row;
          return (
            <div
              key={`n:${n.path}`}
              role="treeitem"
              aria-level={depth + 1}
              aria-selected={n.path === current}
              className={cn(
                "group absolute right-0 left-0 flex h-7 cursor-default items-center gap-1.5 rounded-md pr-1 hover:bg-sidebar-accent/70",
                n.path === current &&
                  "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
              )}
              style={{ top, paddingLeft: depth * 12 + 10 }}
              onClick={() => onOpen(n.path)}
              data-testid="note-item"
              data-path={n.path}
            >
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate" title={n.title}>
                {n.name}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                className="opacity-0 group-hover:opacity-100"
                aria-label={`${n.name} 삭제`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(n.path);
                }}
              >
                <Trash2Icon />
              </Button>
            </div>
          );
        })}
      </div>
      {partial && <p className="p-2 text-xs text-muted-foreground">메모가 많아 일부만 보입니다</p>}
    </div>
  );
}

function SidePanel({
  current,
  meta,
  graph,
  index,
  onOpen,
  onTag,
  onCreate,
}: {
  current: string | null;
  meta: NoteIndex["notes"][number] | undefined;
  graph: ReturnType<typeof buildGraph>;
  index: NoteIndex;
  onOpen: (p: string) => void;
  onTag: (t: string) => void;
  onCreate: (target: string) => void;
}) {
  const titleOf = (p: string) => index.notes.find((n) => n.path === p)?.title ?? p;
  const backlinks = current === null ? [] : [...(graph.incoming.get(current) ?? [])];
  const outgoing = current === null ? [] : [...(graph.outgoing.get(current) ?? [])];
  const unresolved = current === null ? [] : [...(graph.unresolved.get(current) ?? [])];
  return (
    <aside
      className="flex w-60 shrink-0 flex-col gap-4 overflow-y-auto border-l bg-muted/20 p-3 text-sm"
      aria-label="링크와 태그"
    >
      <section data-testid="backlinks">
        <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <LinkIcon className="size-3.5" /> 백링크 {backlinks.length}
        </h3>
        {backlinks.length === 0 && (
          <p className="text-xs text-muted-foreground">이 메모를 가리키는 메모가 없습니다</p>
        )}
        {backlinks.map((p) => (
          <button
            key={p}
            type="button"
            className="block w-full truncate rounded px-1.5 py-1 text-left hover:bg-accent"
            onClick={() => onOpen(p)}
            title={p}
          >
            {titleOf(p)}
          </button>
        ))}
      </section>
      <section>
        <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
          나가는 링크 {outgoing.length + unresolved.length}
        </h3>
        {outgoing.map((p) => (
          <button
            key={p}
            type="button"
            className="block w-full truncate rounded px-1.5 py-1 text-left hover:bg-accent"
            onClick={() => onOpen(p)}
            title={p}
          >
            {titleOf(p)}
          </button>
        ))}
        {unresolved.map((t) => (
          <button
            key={t}
            type="button"
            className="block w-full truncate rounded px-1.5 py-1 text-left text-muted-foreground italic hover:bg-accent"
            onClick={() => onCreate(t)}
            title="없는 메모 (누르면 만든다)"
          >
            {t} +
          </button>
        ))}
      </section>
      <section data-testid="note-tags">
        <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <HashIcon className="size-3.5" /> 태그
        </h3>
        <div className="flex flex-wrap gap-1">
          {(meta?.tags ?? []).length === 0 && <p className="text-xs text-muted-foreground">없음</p>}
          {(meta?.tags ?? []).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => onTag(t)}
              className="rounded-full border px-2 py-0.5 text-xs hover:bg-accent"
            >
              #{t}
            </button>
          ))}
        </div>
      </section>
    </aside>
  );
}
