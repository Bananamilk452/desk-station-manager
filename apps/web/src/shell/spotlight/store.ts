import { DEFAULT_SPOTLIGHT_HOTKEYS, type SpotlightHotkey } from "@desk/shared";
import { create } from "zustand";

// 스포트라이트 열림 상태와 단축키 (T5.13). 단축키는 shell 모듈의 device 설정에 저장한다 (layout.ts).

interface SpotlightState {
  open: boolean;
  /** 열 때 채울 검색어 */
  initialQuery: string;
  hotkeys: SpotlightHotkey[];
  show: (query?: string) => void;
  hide: () => void;
  toggle: () => void;
  setHotkeys: (keys: SpotlightHotkey[]) => void;
}

export const useSpotlightStore = create<SpotlightState>((set) => ({
  open: false,
  initialQuery: "",
  hotkeys: DEFAULT_SPOTLIGHT_HOTKEYS,
  show: (query = "") => set({ open: true, initialQuery: query }),
  hide: () => set({ open: false }),
  toggle: () => set((s) => ({ open: !s.open, initialQuery: "" })),
  setHotkeys: (hotkeys) => set({ hotkeys }),
}));
