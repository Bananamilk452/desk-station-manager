import type { ShellKind } from "@desk/module-sdk/web";
import { DEFAULT_MOBILE_PINNED, type ShellMode } from "@desk/shared";
import { create } from "zustand";

// 셸 전환 (T13.2, ADR 052): 화면 폭(768px 미만)이나 터치 전용 기기면 모바일 셸. 설정(`shell.shellMode`, 기기별)으로 강제한다.
// 데스크톱 셸과 모바일 셸은 같은 앱 컴포넌트, 같은 창 스토어를 쓴다. 셸만 바뀐다.

export const NARROW_QUERY = "(max-width: 767.98px)";
/** 마우스가 없는 기기 (폰, 태블릿) */
export const TOUCH_ONLY_QUERY = "(hover: none) and (pointer: coarse)";

export function autoShellKind(media: (q: string) => boolean): ShellKind {
  return media(NARROW_QUERY) || media(TOUCH_ONLY_QUERY) ? "mobile" : "desktop";
}

export function resolveShellKind(mode: ShellMode, media: (q: string) => boolean): ShellKind {
  if (mode === "desktop" || mode === "mobile") return mode;
  return autoShellKind(media);
}

const matches = (q: string) =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(q).matches
    : false;

interface ShellPrefs {
  mode: ShellMode;
  /** 모바일 하단 고정 앱 (`home` = 대시보드) */
  pinned: string[];
  kind: ShellKind;
  setMode: (m: ShellMode) => void;
  setPinned: (p: string[]) => void;
  /** 화면 크기/입력 장치가 바뀌었을 때 다시 계산한다 */
  recompute: () => void;
}

export const useShellPrefs = create<ShellPrefs>((set, get) => ({
  mode: "auto",
  pinned: [...DEFAULT_MOBILE_PINNED],
  kind: resolveShellKind("auto", matches),
  setMode: (mode) => set({ mode, kind: resolveShellKind(mode, matches) }),
  setPinned: (pinned) => set({ pinned: pinned.slice(0, 4) }),
  recompute: () => {
    const kind = resolveShellKind(get().mode, matches);
    if (kind !== get().kind) set({ kind });
  },
}));

if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  for (const q of [NARROW_QUERY, TOUCH_ONLY_QUERY])
    window.matchMedia(q).addEventListener("change", () => useShellPrefs.getState().recompute());
}

export const getShellKind = (): ShellKind => useShellPrefs.getState().kind;
export function subscribeShellKind(fn: () => void): () => void {
  return useShellPrefs.subscribe((s, prev) => {
    if (s.kind !== prev.kind) fn();
  });
}
