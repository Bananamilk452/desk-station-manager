import { useSyncExternalStore } from "react";

// 파일 클립보드 (Ctrl+C/X/V, T2.17). 파일 앱 창끼리 공유한다.

export interface FileClipboard {
  mode: "copy" | "cut";
  paths: string[];
}

let current: FileClipboard | null = null;
const listeners = new Set<() => void>();

export const fileClipboard = {
  get: () => current,
  set: (v: FileClipboard | null) => {
    current = v;
    for (const l of listeners) l();
  },
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export function useFileClipboard(): FileClipboard | null {
  return useSyncExternalStore(fileClipboard.subscribe, fileClipboard.get, fileClipboard.get);
}
