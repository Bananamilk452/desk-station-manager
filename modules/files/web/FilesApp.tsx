import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  ApiRequestError,
  deskDragEnd,
  deskDragMove,
  useBackStep,
  useDeskDropTarget,
  useHost,
  useNarrow,
  useRefreshHandler,
  useShellKind,
  type AppProps,
  type DeskDragPayload,
} from "@desk/module-sdk/web";
import { cn } from "@desk/ui/lib/utils";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilesIcon, UploadCloudIcon } from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { formatBytes as formatSize, previewKindOf } from "../shared/kinds.ts";
import { baseName, isSameOrInside, joinPath, parentPath } from "../shared/paths.ts";
import { changedEventSchema, taskSchema, type FileEntry, type TaskInfo } from "../shared/types.ts";
import { filesApi, rawUrl, uploadFile, zipUrl } from "./api.ts";
import { fileClipboard } from "./clipboard.ts";
import {
  FilesContext,
  isSpecial,
  locationFromPath,
  specialLabel,
  type FilesActions,
  type FilesController,
  type Location,
  type ViewMode,
} from "./context.tsx";
import { useDialogs } from "./dialogs.tsx";
import { DeletedVersionsView, ShareDialog, SharesView } from "./history.tsx";
import { FileTypeIcon } from "./icons.tsx";
import { DRAG_PREFIX } from "./items.tsx";
import { FileContextMenu } from "./menus.tsx";
import { hasOsFiles, readDroppedFiles } from "./os-drop.ts";
import { QuickLook } from "./QuickLook.tsx";
import {
  clickSelect,
  emptySelection,
  moveSelection,
  sortEntries,
  type Selection,
  type SortDir,
  type SortKey,
} from "./selection.ts";
import { Sidebar } from "./Sidebar.tsx";
import { mergeTask, TaskPanel, TASKS_KEY } from "./TaskPanel.tsx";
import { Toolbar } from "./Toolbar.tsx";
import { TRASH_KEY, TrashView } from "./TrashView.tsx";
import { Viewer } from "./Viewer.tsx";
import { ColumnView } from "./views/ColumnView.tsx";
import { IconView } from "./views/IconView.tsx";
import { ListView } from "./views/ListView.tsx";

// 파일 관리자 앱 (SPEC 7.1, T2.13~T2.23)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 10_000 } },
});

export default function FilesApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      {props.params["view"] !== undefined ? (
        <Viewer windowId={props.windowId} path={props.params["view"]} />
      ) : (
        <FilesWindow {...props} />
      )}
    </QueryClientProvider>
  );
}

interface Prefs {
  view: ViewMode;
  sort: { key: SortKey; dir: SortDir };
  showHidden: boolean;
}
const PREFS_KEY = "desk.files.prefs";
const defaultPrefs: Prefs = { view: "list", sort: { key: "name", dir: "asc" }, showHidden: false };

function loadPrefs(): Prefs {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null");
    if (typeof raw !== "object" || raw === null) return defaultPrefs;
    const v =
      "view" in raw && (raw.view === "list" || raw.view === "icons" || raw.view === "columns")
        ? raw.view
        : "list";
    const showHidden = "showHidden" in raw && raw.showHidden === true;
    const sortRaw =
      "sort" in raw && typeof raw.sort === "object" && raw.sort !== null ? raw.sort : {};
    const key =
      "key" in sortRaw &&
      (sortRaw.key === "mtime" || sortRaw.key === "size" || sortRaw.key === "type")
        ? sortRaw.key
        : "name";
    const dir = "dir" in sortRaw && sortRaw.dir === "desc" ? "desc" : "asc";
    return { view: v, showHidden, sort: { key, dir } };
  } catch {
    return defaultPrefs;
  }
}

const ROOT_LOCATION: Location = { kind: "dir", path: "/" };

/** 폴더 한 단계 = 뒤로 가기 한 단계 (좁은 화면) */
function BackLevel({ onBack }: { onBack: () => void }) {
  useBackStep(true, onBack);
  return null;
}

function initialLocation(params: Record<string, string>): Location {
  return locationFromPath(params["path"]);
}

export function errorText(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

function FilesWindow({ windowId, params }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const dialogs = useDialogs();
  const [history, setHistory] = useState<{ stack: Location[]; index: number }>(() => ({
    stack: [initialLocation(params)],
    index: 0,
  }));
  const location = history.stack[history.index] ?? ROOT_LOCATION;
  const cwd = isSpecial(location) ? "/" : location.path;
  const [shareTarget, setShareTarget] = useState<{ path: string; isDir: boolean } | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [quick, setQuick] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dragging, setDragging] = useState<DeskDragPayload | null>(null);
  const [osDragOver, setOsDragOver] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // 좁은 화면 (T13.6): 사이드바는 따로 한 화면, 컬럼 보기 대신 목록, 폴더 이동은 뒤로 가기와 맞춘다
  const [measureRef, narrow] = useNarrow();
  // 모바일 셸은 앱마다 창이 하나라 뷰어 창을 따로 띄우면 이 창이 뷰어로 바뀐다. 퀵룩으로 대신 연다
  const mobile = useShellKind() === "mobile";
  const [showSidebar, setShowSidebar] = useState(false);
  const setRootRef = useCallback(
    (el: HTMLDivElement | null) => {
      rootRef.current = el;
      measureRef(el);
    },
    [measureRef],
  );
  const mainRef = useRef<HTMLDivElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const modifiers = useRef({ copy: false });

  const updatePrefs = (p: Partial<Prefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      return next;
    });

  // 딥링크로 같은 창의 path가 바뀌면 이동한다
  const [lastParam, setLastParam] = useState(params["path"]);
  if (params["path"] !== lastParam) {
    setLastParam(params["path"]);
    if (params["path"] !== undefined) {
      const loc = initialLocation(params);
      setHistory((h) => ({ stack: [...h.stack.slice(0, h.index + 1), loc], index: h.index + 1 }));
    }
  }

  const list = useQuery({
    queryKey:
      location.kind === "search"
        ? ["files", "search", location.path, location.query]
        : ["files", "list", cwd, prefs.showHidden],
    queryFn: async ({ signal }) =>
      location.kind === "search"
        ? filesApi.search(location.path, location.query, signal)
        : filesApi.list(cwd, { hidden: prefs.showHidden }, signal),
    enabled: !isSpecial(location),
  });
  const entries = useMemo(
    () => sortEntries(list.data?.entries ?? [], prefs.sort.key, prefs.sort.dir),
    [list.data, prefs.sort.key, prefs.sort.dir],
  );
  const order = useMemo(() => entries.map((e) => e.path), [entries]);
  const favorites = useQuery({ queryKey: ["files", "favorites"], queryFn: filesApi.favorites });
  const favoritePaths = useMemo(
    () => (favorites.data?.items ?? []).map((f) => f.path),
    [favorites.data],
  );

  const toastError = useCallback(
    (title: string) => (err: unknown) =>
      host.toast({ title, body: errorText(err), severity: "error" }),
    [host],
  );

  // 창 제목
  const title = isSpecial(location)
    ? specialLabel(location)
    : location.kind === "search"
      ? `검색: ${location.query}`
      : cwd === "/"
        ? "파일"
        : baseName(cwd);
  useEffect(() => {
    host.setWindowTitle(windowId, title);
  }, [host, windowId, title]);

  // SSE: 변경 감지(T2.11)와 작업 진행률(T2.6)
  useEffect(() => {
    const offChanged = host.events.subscribe("files", "changed", (raw) => {
      const parsed = changedEventSchema.safeParse(raw);
      if (!parsed.success) return;
      for (const dir of parsed.data.dirs) {
        void qc.invalidateQueries({ queryKey: ["files", "list", dir] });
        void qc.invalidateQueries({ queryKey: ["files", "tree", dir] });
      }
      void qc.invalidateQueries({ queryKey: ["files", "search"] });
    });
    const offTask = host.events.subscribe("files", "task", (raw) => {
      const parsed = taskSchema.safeParse(raw);
      if (!parsed.success) return;
      const t: TaskInfo = parsed.data;
      qc.setQueryData<TaskInfo[]>(TASKS_KEY, (cur) => mergeTask(cur, t));
      if (t.state !== "running") {
        for (const dir of t.dirs) {
          void qc.invalidateQueries({ queryKey: ["files", "list", dir] });
          void qc.invalidateQueries({ queryKey: ["files", "tree", dir] });
        }
        if (["trash", "restore", "delete", "empty-trash"].includes(t.kind))
          void qc.invalidateQueries({ queryKey: TRASH_KEY });
      }
    });
    return () => {
      offChanged();
      offTask();
    };
  }, [host, qc]);

  // 작업 실패/완료 알림은 시작한 창에서만 보여 준다
  const watchTask = useCallback(
    (task: TaskInfo, doneMessage?: string) => {
      const settle = (t: TaskInfo) => {
        if (t.state === "failed")
          host.toast({ title: `${task.title} 실패`, body: t.error ?? "", severity: "error" });
        else if (t.state === "done" && doneMessage !== undefined)
          host.toast({ title: doneMessage, severity: "success" });
      };
      qc.setQueryData<TaskInfo[]>(TASKS_KEY, (cur) => mergeTask(cur, task));
      // 응답보다 SSE 완료 이벤트가 먼저 왔을 수 있다
      const cached = qc.getQueryData<TaskInfo[]>(TASKS_KEY)?.find((t) => t.id === task.id);
      if (cached !== undefined && cached.state !== "running") {
        settle(cached);
        return;
      }
      const off = host.events.subscribe("files", "task", (raw) => {
        const parsed = taskSchema.safeParse(raw);
        if (!parsed.success || parsed.data.id !== task.id || parsed.data.state === "running")
          return;
        off();
        settle(parsed.data);
      });
    },
    [host, qc],
  );

  const navigate = useCallback((to: Location | string) => {
    const loc: Location = typeof to === "string" ? locationFromPath(to) : to;
    setHistory((h) => {
      const cur = h.stack[h.index];
      if (cur !== undefined && JSON.stringify(cur) === JSON.stringify(loc)) return h;
      return {
        stack: [...h.stack.slice(0, h.index + 1), loc].slice(-100),
        index: Math.min(h.index + 1, 99),
      };
    });
    setSelection(emptySelection);
    setRenaming(null);
    setQuick(null);
  }, []);

  const select = useCallback(
    (path: string, mods: { shift: boolean; toggle: boolean }) =>
      setSelection((s) => clickSelect(s, order, path, mods)),
    [order],
  );
  const selectedEntries = useCallback(
    () => entries.filter((e) => selection.selected.has(e.path)),
    [entries, selection],
  );

  /** 충돌을 확인하고 필요하면 사용자에게 물은 뒤 정책을 돌려준다 */
  const resolvePolicy = useCallback(
    async (sources: string[], dest: string) => {
      const { conflicts } = await filesApi.conflicts(sources, dest);
      if (conflicts.length === 0) return "rename" as const;
      return dialogs.askConflict(conflicts);
    },
    [dialogs],
  );

  const actions: FilesActions = useMemo(() => {
    const a: FilesActions = {
      copy: (paths) => {
        fileClipboard.set({ mode: "copy", paths });
        host.toast({ title: `${paths.length}개 항목을 복사했습니다` });
      },
      cut: (paths) => {
        fileClipboard.set({ mode: "cut", paths });
        host.toast({ title: `${paths.length}개 항목을 잘라냈습니다` });
      },
      transfer: async (mode, sources, dest) => {
        const valid = sources.filter(
          (s) => !isSameOrInside(s, dest) && !(mode === "move" && parentPath(s) === dest),
        );
        if (valid.length === 0) return;
        try {
          // 같은 폴더에 복사하면 항상 이름이 겹치므로 묻지 않고 "이름 (2)"로 만든다 (Finder와 같다)
          const sameDir = mode === "copy" && valid.every((s) => parentPath(s) === dest);
          const policy = sameDir ? "rename" : await resolvePolicy(valid, dest);
          if (policy === null) return;
          const { task } = await filesApi.transfer(mode, valid, dest, policy);
          watchTask(task);
        } catch (err) {
          toastError(mode === "copy" ? "복사하지 못했습니다" : "옮기지 못했습니다")(err);
        }
      },
      paste: async (dest) => {
        const clip = fileClipboard.get();
        if (clip === null) return;
        await a.transfer(clip.mode === "cut" ? "move" : "copy", clip.paths, dest);
        if (clip.mode === "cut") fileClipboard.set(null);
      },
      trash: async (paths) => {
        if (paths.length === 0) return;
        try {
          const { task } = await filesApi.trash(paths);
          watchTask(task, `${paths.length}개 항목을 휴지통으로 옮겼습니다`);
          setSelection(emptySelection);
        } catch (err) {
          toastError("삭제하지 못했습니다")(err);
        }
      },
      download: (paths) => {
        const single = paths.length === 1 ? entries.find((e) => e.path === paths[0]) : undefined;
        const url =
          single !== undefined && single.type === "file"
            ? rawUrl(single.path, true)
            : zipUrl(paths);
        const link = document.createElement("a");
        link.href = url;
        link.download = "";
        link.rel = "noopener";
        document.body.append(link);
        link.click();
        link.remove();
      },
      compress: (paths) => {
        void (async () => {
          const initial = paths.length === 1 ? `${baseName(paths[0] ?? "")}.zip` : "압축.zip";
          const name = await dialogs.prompt("압축하기", "ZIP 파일 이름", initial);
          if (name === null) return;
          const { task } = await filesApi.compress(
            paths,
            name.endsWith(".zip") ? name : `${name}.zip`,
          );
          watchTask(task, `${name} 압축을 마쳤습니다`);
        })().catch(toastError("압축하지 못했습니다"));
      },
      extract: async (path, mode) => {
        try {
          let conflict: "rename" | "overwrite" | "skip" = "rename";
          if (mode === "here") {
            const p = await dialogs.askConflict(["(압축 안의 항목)"]);
            if (p === null) return;
            conflict = p;
          }
          const { task } = await filesApi.extract(path, mode, conflict);
          watchTask(task, `${baseName(path)} 압축을 풀었습니다`);
        } catch (err) {
          toastError("압축을 풀지 못했습니다")(err);
        }
      },
      newFolder: (dir) => {
        void (async () => {
          const name = await dialogs.prompt("새 폴더", "폴더 이름", "새 폴더");
          if (name === null) return;
          const { entry } = await filesApi.mkdir(dir, name);
          await qc.invalidateQueries({ queryKey: ["files", "list", dir] });
          await qc.invalidateQueries({ queryKey: ["files", "tree", dir] });
          setSelection({ selected: new Set([entry.path]), anchor: entry.path });
        })().catch(toastError("폴더를 만들지 못했습니다"));
      },
      newFile: (dir) => {
        void (async () => {
          const name = await dialogs.prompt("새 텍스트 파일", "파일 이름", "새 문서.md");
          if (name === null) return;
          const { entry } = await filesApi.newFile(dir, name);
          await qc.invalidateQueries({ queryKey: ["files", "list", dir] });
          setSelection({ selected: new Set([entry.path]), anchor: entry.path });
        })().catch(toastError("파일을 만들지 못했습니다"));
      },
      properties: (path) => dialogs.properties(path),
      versions: (path) => dialogs.properties(path, "versions"),
      share: (path, isDir) => setShareTarget({ path, isDir }),
      toggleFavorite: async (path) => {
        const next = favoritePaths.includes(path)
          ? favoritePaths.filter((p) => p !== path)
          : [...favoritePaths, path];
        await filesApi.setFavorites(next).catch(toastError("즐겨찾기를 저장하지 못했습니다"));
        await qc.invalidateQueries({ queryKey: ["files", "favorites"] });
      },
      upload: async (items, dir) => {
        if (items.length === 0) return;
        try {
          // 폴더 구조를 먼저 만든다
          const dirs = [...new Set(items.map((i) => i.relDir).filter((d) => d !== ""))].toSorted(
            (x, y) => x.length - y.length,
          );
          for (const rel of dirs) {
            const parts = rel.split("/");
            await filesApi.mkdir(
              joinPath(dir, parts.slice(0, -1).join("/")).replace(/\/$/, "") || "/",
              parts.at(-1) ?? "",
              true,
            );
          }
          const topNames = [
            ...new Set(
              items.map((i) => (i.relDir === "" ? i.file.name : (i.relDir.split("/")[0] ?? ""))),
            ),
          ];
          const { conflicts } = await filesApi.conflicts(
            topNames.map((n) => joinPath(dir, n)),
            dir,
          );
          const fileConflicts = conflicts.filter((n) =>
            items.some((i) => i.relDir === "" && i.file.name === n),
          );
          let policy: "rename" | "overwrite" | "skip" = "rename";
          if (fileConflicts.length > 0) {
            const p = await dialogs.askConflict(fileConflicts);
            if (p === null) return;
            policy = p;
          }
          let ok = 0;
          for (const it of items) {
            const target = it.relDir === "" ? dir : joinPath(dir, it.relDir);
            const out = await uploadFile(it.file, target, policy);
            if (out !== null) ok++;
          }
          host.toast({ title: `${ok}개 파일을 올렸습니다`, severity: "success" });
        } catch (err) {
          toastError("업로드하지 못했습니다")(err);
        }
      },
      openWith: (entry, target) => {
        const app = target === "app" ? host.appForFile(entry.path) : null;
        if (app !== null && app !== "files") host.openApp(app, { path: entry.path });
        else if (mobile) setQuick(entry.path);
        else host.openApp("files", { view: entry.path });
      },
      copyText: (text, label) => {
        void navigator.clipboard
          .writeText(text)
          .then(() => host.toast({ title: `${label}를 복사했습니다`, body: text }))
          .catch(() =>
            host.toast({ title: "클립보드에 쓸 수 없습니다", body: text, severity: "warning" }),
          );
      },
    };
    return a;
  }, [host, qc, dialogs, entries, favoritePaths, resolvePolicy, toastError, watchTask, mobile]);

  /** 열기 연결 (T2.21): 폴더 이동, .md → notes, 이미지/영상/PDF → 내장 뷰어, 텍스트 → 퀵룩, 나머지 → 다운로드 */
  const open = useCallback(
    (entry: FileEntry) => {
      if (entry.broken === true) {
        host.toast({
          title: "열 수 없는 링크입니다",
          body: "파일 볼륨 밖을 가리키거나 대상이 없습니다",
          severity: "warning",
        });
        return;
      }
      if (entry.type === "dir") {
        navigate(entry.path);
        return;
      }
      const app = host.appForFile(entry.path);
      if (app !== null && app !== "files") {
        host.openApp(app, { path: entry.path });
        return;
      }
      const kind = previewKindOf(entry.name);
      if (kind === "image" || kind === "video" || kind === "audio" || kind === "pdf") {
        if (mobile) setQuick(entry.path);
        else host.openApp("files", { view: entry.path });
      } else if (kind === "text" || kind === "code" || kind === "markdown") setQuick(entry.path);
      else actions.download([entry.path]);
    },
    [host, navigate, actions, mobile],
  );

  const controller: FilesController = {
    windowId,
    location,
    cwd,
    navigate,
    canBack: history.index > 0,
    canForward: history.index < history.stack.length - 1,
    back: () => {
      setHistory((h) => ({ ...h, index: Math.max(0, h.index - 1) }));
      setSelection(emptySelection);
    },
    forward: () => {
      setHistory((h) => ({ ...h, index: Math.min(h.stack.length - 1, h.index + 1) }));
      setSelection(emptySelection);
    },
    entries,
    loading: list.isPending && !isSpecial(location),
    error: list.isError ? errorText(list.error) : null,
    selection,
    setSelection,
    select,
    selectedEntries,
    open,
    renaming,
    startRename: (path) => setRenaming(path),
    commitRename: async (path, name) => {
      setRenaming(null);
      try {
        const { entry } = await filesApi.rename(path, name);
        await qc.invalidateQueries({ queryKey: ["files", "list", parentPath(path)] });
        await qc.invalidateQueries({ queryKey: ["files", "tree", parentPath(path)] });
        setSelection({ selected: new Set([entry.path]), anchor: entry.path });
      } catch (err) {
        toastError("이름을 바꾸지 못했습니다")(err);
      }
    },
    cancelRename: () => setRenaming(null),
    quicklook: setQuick,
    view: prefs.view,
    setView: (view) => updatePrefs({ view }),
    sort: prefs.sort,
    setSort: (sort) => updatePrefs({ sort }),
    showHidden: prefs.showHidden,
    setShowHidden: (showHidden) => updatePrefs({ showHidden }),
    favorites: favoritePaths,
    dropTarget,
    actions,
    askConflict: dialogs.askConflict,
    touch: narrow,
  };
  const view: ViewMode = narrow && prefs.view === "columns" ? "list" : prefs.view;
  useBackStep(narrow && showSidebar, () => setShowSidebar(false));
  useRefreshHandler(windowId, () => qc.invalidateQueries({ queryKey: ["files"] }));

  // 단축키 (T2.17): 이 창 안에 포커스가 있을 때만
  useHotkeys(
    [
      "f2",
      "delete",
      "mod+c",
      "mod+x",
      "mod+v",
      "space",
      "enter",
      "mod+a",
      "backspace",
      "alt+up",
      "up",
      "down",
      "left",
      "right",
      "escape",
      "mod+backspace",
      "mod+i",
    ],
    (e) => {
      if (isSpecial(location) || renaming !== null) return;
      const sel = [...selection.selected];
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (key === "f2" && sel.length === 1) setRenaming(sel[0] ?? null);
      else if (key === "delete" || (mod && key === "backspace")) void actions.trash(sel);
      else if (mod && key === "c" && sel.length > 0) actions.copy(sel);
      else if (mod && key === "x" && sel.length > 0) actions.cut(sel);
      else if (mod && key === "v") void actions.paste(cwd);
      else if (mod && key === "a")
        setSelection({ selected: new Set(order), anchor: order[0] ?? null });
      else if (mod && key === "i" && sel.length === 1) actions.properties(sel[0] ?? cwd);
      else if (key === " " && sel.length > 0)
        setQuick((q) => (q === null ? (sel.at(-1) ?? null) : null));
      else if (key === "enter" && sel.length === 1) {
        const entry = entries.find((x) => x.path === sel[0]);
        if (entry !== undefined) open(entry);
      } else if (key === "backspace" || (e.altKey && key === "arrowup")) {
        if (cwd !== "/") navigate(parentPath(cwd));
      } else if (key === "escape") setSelection(emptySelection);
      else if (key === "arrowdown" || key === "arrowright")
        setSelection((s) =>
          moveSelection(
            s,
            order,
            prefs.view === "icons" && key === "arrowdown" ? iconCols(mainRef.current) : 1,
            e.shiftKey,
          ),
        );
      else if (key === "arrowup" || key === "arrowleft")
        setSelection((s) =>
          moveSelection(
            s,
            order,
            prefs.view === "icons" && key === "arrowup" ? -iconCols(mainRef.current) : -1,
            e.shiftKey,
          ),
        );
    },
    {
      preventDefault: true,
      // 목록 항목(role=option)에 포커스가 있어도 동작하게 한다. 입력 칸에서는 동작하지 않는다.
      enableOnFormTags: ["option"],
      // 이 창 안에 포커스가 있을 때만 (다른 창의 단축키와 겹치지 않게)
      ignoreEventWhen: (e) =>
        !(e.target instanceof Node && rootRef.current?.contains(e.target) === true),
    },
    [selection, entries, order, cwd, location, renaming, actions, open, navigate, prefs.view],
  );

  // 드래그앤드롭 (T2.18, T2.19)
  // 좁은 화면(터치)에서는 끌기가 스크롤과 겹치므로 끈다
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 6 } });
  const sensors = useSensors(narrow ? null : pointer);
  const payloadFor = (paths: string[]): DeskDragPayload => ({
    source: "files",
    items: paths.map((p) => {
      const e = entries.find((x) => x.path === p);
      return {
        kind: "file" as const,
        path: p,
        name: baseName(p),
        isDir: e?.type === "dir",
        ...(e === undefined ? {} : { size: e.size, mime: e.mime }),
      };
    }),
  });
  useEffect(() => {
    if (dragging === null) return undefined;
    const onKey = (e: KeyboardEvent) => {
      modifiers.current.copy = e.ctrlKey || e.altKey || e.metaKey;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  }, [dragging]);

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    if (!id.startsWith(DRAG_PREFIX)) return;
    const path = id.slice(DRAG_PREFIX.length);
    const paths = selection.selected.has(path) ? [...selection.selected] : [path];
    if (!selection.selected.has(path)) setSelection({ selected: new Set([path]), anchor: path });
    const act = e.activatorEvent;
    modifiers.current.copy =
      act instanceof MouseEvent && (act.ctrlKey || act.altKey || act.metaKey);
    setDragging(payloadFor(paths));
  };
  const onDragMove = (e: DragMoveEvent) => {
    if (dragging === null) return;
    const overPath = e.over?.data.current?.["path"];
    setDropTarget(typeof overPath === "string" ? overPath : null);
    if (e.over === null) {
      const p = pointerOf(e);
      deskDragMove(p.x, p.y, dragging);
    }
  };
  const onDragEnd = (e: DragEndEvent) => {
    const payload = dragging;
    setDragging(null);
    setDropTarget(null);
    if (payload === null) return;
    const paths = payload.items.map((i) => i.path);
    const overPath = e.over?.data.current?.["path"];
    if (typeof overPath === "string") {
      if (paths.includes(overPath)) return;
      void actions.transfer(modifiers.current.copy ? "copy" : "move", paths, overPath);
      return;
    }
    const p = pointerOf(e);
    // 창 밖(다른 앱 창)에 놓으면 셸 드래그 프로토콜로 넘긴다
    deskDragEnd(p.x, p.y, payload);
  };

  // 다른 파일 창에서 끌어 온 항목 받기 (창 간 드래그)
  const deskOver = useDeskDropTarget(mainRef, {
    accepts: (p) =>
      p.source === "files" &&
      location.kind === "dir" &&
      p.items.every((i) => parentPath(i.path) !== cwd),
    onDrop: (p) =>
      void actions.transfer(
        "move",
        p.items.map((i) => i.path),
        cwd,
      ),
  });

  const quickEntry = quick === null ? undefined : entries.find((x) => x.path === quick);
  const closeQuick = () => {
    setQuick(null);
    rootRef.current?.focus();
  };
  useBackStep(narrow && quickEntry !== undefined, closeQuick);

  return (
    <FilesContext.Provider value={controller}>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
        accessibility={{
          screenReaderInstructions: {
            draggable:
              "끌어서 다른 폴더나 다른 창으로 옮길 수 있습니다. Ctrl을 누른 채 놓으면 복사합니다.",
          },
        }}
      >
        <div
          ref={setRootRef}
          tabIndex={-1}
          className="flex h-full min-h-0 outline-none"
          onPointerDown={(e) => {
            if (!(e.target instanceof HTMLInputElement))
              rootRef.current?.focus({ preventScroll: true });
          }}
          data-testid="files-app"
          data-narrow={narrow}
          data-pane={narrow ? (showSidebar ? "sidebar" : "list") : "all"}
        >
          {/* 좁은 화면에서 폴더를 한 단계씩 들어갈 때마다 뒤로 가기 단계를 하나씩 쌓는다 */}
          {narrow &&
            history.stack
              .slice(1, history.index + 1)
              .map((_, i) => <BackLevel key={i} onBack={controller.back} />)}
          {(!narrow || showSidebar) && (
            <div
              className={cn("contents", narrow && "flex w-full [&>*]:w-full [&>*]:border-r-0")}
              onClickCapture={(e) => {
                // 좁은 화면: 위치를 고르면 목록으로 돌아간다
                if (narrow && e.target instanceof Element && e.target.closest("button") !== null)
                  setTimeout(() => setShowSidebar(false), 0);
              }}
            >
              <Sidebar />
            </div>
          )}
          <div
            className={cn(
              "relative flex min-w-0 flex-1 flex-col",
              narrow && showSidebar && "hidden",
            )}
          >
            <Toolbar
              onUpload={() => uploadInput.current?.click()}
              right={<TaskPanel />}
              {...(narrow ? { onMenu: () => setShowSidebar(true) } : {})}
            />
            <div
              ref={mainRef}
              className={cn(
                "relative min-h-0 flex-1",
                (osDragOver || deskOver) && "ring-2 ring-primary ring-inset",
              )}
              onDragOver={(e) => {
                if (location.kind !== "dir" || !hasOsFiles(e.dataTransfer)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                setOsDragOver(true);
              }}
              onDragLeave={(e) => {
                if (
                  e.currentTarget.contains(e.relatedTarget instanceof Node ? e.relatedTarget : null)
                )
                  return;
                setOsDragOver(false);
              }}
              onDrop={(e) => {
                if (!hasOsFiles(e.dataTransfer)) return;
                e.preventDefault();
                setOsDragOver(false);
                void readDroppedFiles(e.dataTransfer).then((items) => actions.upload(items, cwd));
              }}
            >
              {location.kind === "trash" ? (
                <TrashView
                  confirm={dialogs.confirm}
                  onError={toastError("휴지통 작업에 실패했습니다")}
                />
              ) : location.kind === "shares" ? (
                <SharesView />
              ) : location.kind === "deleted" ? (
                <DeletedVersionsView />
              ) : (
                <FileContextMenu dir={cwd} onUploadClick={() => uploadInput.current?.click()}>
                  <div className="h-full min-h-0">
                    {view === "columns" && location.kind === "dir" ? (
                      <ColumnView />
                    ) : view === "icons" ? (
                      <IconView />
                    ) : (
                      <ListView key={narrow ? "touch" : "desk"} />
                    )}
                  </div>
                </FileContextMenu>
              )}
              {osDragOver && (
                <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-primary/10">
                  <div className="flex items-center gap-2 rounded-lg bg-background px-4 py-3 text-sm font-medium shadow-lg">
                    <UploadCloudIcon className="size-5 text-primary" /> 여기에 놓으면 업로드합니다
                  </div>
                </div>
              )}
            </div>
            <StatusBar />
            {quickEntry !== undefined && (
              <QuickLook
                entry={quickEntry}
                siblings={entries}
                onClose={closeQuick}
                onNavigate={(p) => {
                  setQuick(p);
                  setSelection({ selected: new Set([p]), anchor: p });
                }}
                {...(!mobile || (host.appForFile(quickEntry.path) ?? "files") !== "files"
                  ? { onOpen: () => actions.openWith(quickEntry, "app") }
                  : {})}
                onDownload={() => actions.download([quickEntry.path])}
              />
            )}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {dragging !== null && <DragPreview payload={dragging} entries={entries} />}
        </DragOverlay>
      </DndContext>
      <input
        ref={uploadInput}
        type="file"
        multiple
        hidden
        aria-label="업로드할 파일"
        data-testid="upload-input"
        onChange={(e) => {
          const fl = [...(e.target.files ?? [])];
          e.target.value = "";
          void actions.upload(
            fl.map((file) => ({ file, relDir: "" })),
            cwd,
          );
        }}
      />
      {dialogs.node}
      {shareTarget !== null && (
        <ShareDialog
          path={shareTarget.path}
          isDir={shareTarget.isDir}
          onClose={() => setShareTarget(null)}
        />
      )}
    </FilesContext.Provider>
  );
}

function pointerOf(e: DragMoveEvent | DragEndEvent) {
  const act = e.activatorEvent;
  const x = act instanceof MouseEvent ? act.clientX : 0;
  const y = act instanceof MouseEvent ? act.clientY : 0;
  return { x: x + e.delta.x, y: y + e.delta.y };
}

function iconCols(el: HTMLElement | null): number {
  if (el === null) return 1;
  return Math.max(1, Math.floor((el.clientWidth - 16) / 112));
}

function DragPreview({ payload, entries }: { payload: DeskDragPayload; entries: FileEntry[] }) {
  const first = entries.find((e) => e.path === payload.items[0]?.path);
  return (
    <div
      className="pointer-events-none flex w-max items-center gap-2 rounded-md border bg-background/95 px-2.5 py-1.5 text-sm shadow-lg"
      data-testid="drag-preview"
    >
      {first !== undefined ? (
        <FileTypeIcon entry={first} className="size-4" />
      ) : (
        <FilesIcon className="size-4" />
      )}
      <span className="max-w-48 truncate">{first?.name ?? "항목"}</span>
      {payload.items.length > 1 && (
        <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
          {payload.items.length}
        </span>
      )}
    </div>
  );
}

function StatusBar() {
  const files = useFilesSafe();
  if (files === null) return null;
  const sel = files.selectedEntries();
  const bytes = sel.reduce((n, e) => n + (e.type === "file" ? e.size : 0), 0);
  return (
    <div
      className="flex h-6 shrink-0 items-center gap-3 border-t bg-muted/30 px-3 text-xs text-muted-foreground"
      data-testid="files-status"
    >
      <span>항목 {files.entries.length}개</span>
      {sel.length > 0 && (
        <span>
          {sel.length}개 선택{bytes > 0 ? ` · ${formatSize(bytes)}` : ""}
        </span>
      )}
    </div>
  );
}

function useFilesSafe() {
  return useContext(FilesContext);
}
