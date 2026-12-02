import { create } from "zustand";

// 셸 전역 상태. 창 관리자(T1.44)는 1단계에서 별도 스토어로 추가한다.
export interface ShellState {
  launcherOpen: boolean;
  toggleLauncher: () => void;
  closeLauncher: () => void;
}

export const useShellStore = create<ShellState>((set) => ({
  launcherOpen: false,
  toggleLauncher: () => set((s) => ({ launcherOpen: !s.launcherOpen })),
  closeLauncher: () => set({ launcherOpen: false }),
}));
