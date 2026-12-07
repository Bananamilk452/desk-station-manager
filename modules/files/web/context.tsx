import { createContext, useContext } from "react";
import type { ConflictPolicy, FileEntry } from "../shared/types.ts";
import type { Selection, SortDir, SortKey } from "./selection.ts";

// 파일 앱 창 하나의 상태와 동작. 하위 컴포넌트는 useFiles()로 쓴다.

export type Location =
  | { kind: "dir"; path: string }
  | { kind: "trash" }
  /** 공유 링크 목록 (T11.19) */
  | { kind: "shares" }
  /** 삭제된 파일의 버전 (T11.8) */
  | { kind: "deleted" }
  | { kind: "search"; path: string; query: string };

export type SpecialLocation = Extract<Location, { kind: "trash" | "shares" | "deleted" }>;

/** 폴더가 아닌 화면 (주소 `trash:`, `share:`, `versions:`) */
export const SPECIAL_VIEWS: Record<string, { loc: SpecialLocation; label: string }> = {
  "trash:": { loc: { kind: "trash" }, label: "휴지통" },
  "share:": { loc: { kind: "shares" }, label: "공유 링크" },
  "versions:": { loc: { kind: "deleted" }, label: "삭제된 파일의 버전" },
};

export function isSpecial(loc: Location): loc is SpecialLocation {
  return loc.kind === "trash" || loc.kind === "shares" || loc.kind === "deleted";
}

export function specialLabel(loc: SpecialLocation): string {
  return Object.values(SPECIAL_VIEWS).find((v) => v.loc.kind === loc.kind)?.label ?? "";
}

export function locationFromPath(p: string | undefined): Location {
  if (p !== undefined) {
    const special = SPECIAL_VIEWS[p];
    if (special !== undefined) return special.loc;
  }
  return { kind: "dir", path: p !== undefined && p.startsWith("/") ? p : "/" };
}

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
  /** 공유 링크 만들기 다이얼로그 (T11.19) */
  share: (path: string, isDir: boolean) => void;
  /** 버전 기록 (T11.9): 파일 정보 보기의 버전 탭 */
  versions: (path: string) => void;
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
  /** 좁은 화면/터치 (T13.6): 한 번 누르면 열고, 끌어서 옮기기를 끈다 */
  touch: boolean;
}

export const FilesContext = createContext<FilesController | null>(null);

export function useFiles(): FilesController {
  const c = useContext(FilesContext);
  if (c === null) throw new Error("FilesContext가 없습니다");
  return c;
}
