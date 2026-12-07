import { create } from "zustand";

/** 대시보드 편집 모드 (작업표시줄 버튼과 대시보드가 함께 쓴다) */
export const useDashboardStore = create<{ editing: boolean; setEditing: (v: boolean) => void }>(
  (set) => ({
    editing: false,
    setEditing: (editing) => set({ editing }),
  }),
);
