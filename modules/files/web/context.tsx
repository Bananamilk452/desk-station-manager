import { createContext, useContext } from "react";
import type { ConflictPolicy, FileEntry } from "../shared/types.ts";
import type { Selection, SortDir, SortKey } from "./selection.ts";

// 파일 앱 창 하나의 상태와 동작. 하위 컴포넌트는 useFiles()로 쓴다.

export type Location =
  | { kind: "dir"; path: string }
  | { kind: "trash" }
  | { kind: "search"; path: string; query: string };

export type ViewMode = "list" | "icons" | "columns";

export interface FilesActions {
  copy: (paths: string[]) => void;
  cut: (paths: string[]) => void;
  paste: (destDir: string) => Promise<void>;
  transfer: (mode: "copy" | "move", sources: string[], destDir: string) => Promise<void>;
  trash: (paths: string[]) => Promise<void>;
  download: (paths: string[]) => void;
  compress: (paths: string[]) => void;
  extract: (path: string, mode: "folder" | "here") => Promise<void>;
  newFolder: (dir: string) => void;
  newFile: (dir: string) => void;
  properties: (path: string) => void;
  toggleFavorite: (path: string) => Promise<void>;
  upload: (files: Array<{ file: File; relDir: string }>, dir: string) => Promise<void>;
  openWith: (entry: FileEntry, target: "app" | "viewer") => void;
  copyText: (text: string, label: string) => void;
}

export interface FilesController {
  windowId: string;
  location: Location;
  /** 현재 폴더 (휴지통/검색이면 기준 폴더) */
  cwd: string;
  navigate: (loc: Location | string) => void;
  canBack: boolean;
  canForward: boolean;
  back: () => void;
  forward: () => void;
  entries: FileEntry[];
  loading: boolean;
  error: string | null;
  selection: Selection;
  setSelection: (s: Selection) => void;
  select: (path: string, mods: { shift: boolean; toggle: boolean }) => void;
  selectedEntries: () => FileEntry[];
  open: (entry: FileEntry) => void;
  renaming: string | null;
  startRename: (path: string) => void;
  commitRename: (path: string, name: string) => Promise<void>;
  cancelRename: () => void;
  quicklook: (path: string | null) => void;
  view: ViewMode;
  setView: (v: ViewMode) => void;
  sort: { key: SortKey; dir: SortDir };
  setSort: (s: { key: SortKey; dir: SortDir }) => void;
  showHidden: boolean;
  setShowHidden: (v: boolean) => void;
  favorites: string[];
  /** 드래그 중 강조할 폴더 */
  dropTarget: string | null;
  actions: FilesActions;
  /** 충돌 확인 다이얼로그 (취소하면 null) */
  askConflict: (names: string[]) => Promise<ConflictPolicy | null>;
}

export const FilesContext = createContext<FilesController | null>(null);

export function useFiles(): FilesController {
  const c = useContext(FilesContext);
  if (c === null) throw new Error("FilesContext가 없습니다");
  return c;
}
