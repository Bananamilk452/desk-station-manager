import { create } from "zustand";
import {
  cascadePosition,
  clampRect,
  rectForZone,
  type Rect,
  type Size,
  type SnapZone,
} from "./geometry.ts";

// 창 관리자 상태 (T1.44, T1.46, SPEC 7.15). daedalOS/Puter는 동작만 참고했고 코드는 가져오지 않았다 (ADR 009).

export interface WindowState extends Rect {
  id: string;
  appId: string;
  title: string;
  z: number;
  minimized: boolean;
  maximized: boolean;
  /** 최대화/스냅 전 위치 (복원용) */
  restore: Rect | null;
  minSize: Size;
  params: Record<string, string>;
}

export interface AppWindowSpec {
  appId: string;
  title: string;
  defaultSize: Size;
  minSize?: Size | undefined;
  singleton?: boolean | undefined;
}

/** 레이아웃 복원용으로 저장하는 형식 (shell 모듈 device 설정의 layout) */
export interface SavedWindow {
  appId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minimized: boolean;
  maximized: boolean;
  params: Record<string, string>;
}

export interface WindowStore {
  windows: WindowState[];
  focusedId: string | null;
  viewport: Size;
  nextZ: number;
  setViewport: (v: Size) => void;
  open: (spec: AppWindowSpec, params?: Record<string, string>) => string;
  close: (id: string) => void;
  focus: (id: string) => void;
  minimize: (id: string) => void;
  /** 작업표시줄 버튼: 최소화 ↔ 포커스 */
  toggleFromTaskbar: (id: string) => void;
  toggleMaximize: (id: string) => void;
  moveTo: (id: string, x: number, y: number) => void;
  setRect: (id: string, r: Rect) => void;
  snap: (id: string, zone: Exclude<SnapZone, null>) => void;
  setTitle: (id: string, title: string) => void;
  hydrate: (saved: SavedWindow[], specs: Map<string, AppWindowSpec>) => void;
  serialize: () => SavedWindow[];
  reset: () => void;
}

const MIN_DEFAULT: Size = { w: 240, h: 160 };
let counter = 0;
const newId = (appId: string) => `${appId}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

const topVisible = (windows: WindowState[], exclude?: string) =>
  windows
    .filter((w) => !w.minimized && w.id !== exclude)
    .reduce<WindowState | null>((top, w) => (top === null || w.z > top.z ? w : top), null);

export const useWindowStore = create<WindowStore>((set, get) => ({
  windows: [],
  focusedId: null,
  viewport: { w: 1280, h: 760 },
  nextZ: 1,

  setViewport: (viewport) =>
    set((s) => ({
      viewport,
      windows: s.windows.map((w) =>
        w.maximized
          ? { ...w, ...rectForZone("top", viewport) }
          : { ...w, ...clampRect(w, viewport, w.minSize) },
      ),
    })),

  open: (spec, params = {}) => {
    const s = get();
    if (spec.singleton === true) {
      const existing = s.windows.find((w) => w.appId === spec.appId);
      if (existing !== undefined) {
        // 이미 열려 있으면 앞으로 가져오고 파라미터(딥링크)를 갱신한다
        set((st) => ({
          windows: st.windows.map((w) =>
            w.id === existing.id
              ? { ...w, minimized: false, z: st.nextZ, params: { ...w.params, ...params } }
              : w,
          ),
          focusedId: existing.id,
          nextZ: st.nextZ + 1,
        }));
        return existing.id;
      }
    }
    const minSize = spec.minSize ?? MIN_DEFAULT;
    const rect = clampRect(
      cascadePosition(spec.defaultSize, s.viewport, s.windows.length),
      s.viewport,
      minSize,
    );
    const win: WindowState = {
      id: newId(spec.appId),
      appId: spec.appId,
      title: spec.title,
      ...rect,
      z: s.nextZ,
      minimized: false,
      maximized: false,
      restore: null,
      minSize,
      params,
    };
    set({ windows: [...s.windows, win], focusedId: win.id, nextZ: s.nextZ + 1 });
    return win.id;
  },

  close: (id) =>
    set((s) => {
      const windows = s.windows.filter((w) => w.id !== id);
      return {
        windows,
        focusedId: s.focusedId === id ? (topVisible(windows)?.id ?? null) : s.focusedId,
      };
    }),

  focus: (id) =>
    set((s) => {
      const w = s.windows.find((x) => x.id === id);
      if (w === undefined) return {};
      if (s.focusedId === id && !w.minimized) return {};
      return {
        windows: s.windows.map((x) => (x.id === id ? { ...x, z: s.nextZ, minimized: false } : x)),
        focusedId: id,
        nextZ: s.nextZ + 1,
      };
    }),

  minimize: (id) =>
    set((s) => {
      const windows = s.windows.map((w) => (w.id === id ? { ...w, minimized: true } : w));
      return {
        windows,
        focusedId: s.focusedId === id ? (topVisible(windows, id)?.id ?? null) : s.focusedId,
      };
    }),

  toggleFromTaskbar: (id) => {
    const s = get();
    const w = s.windows.find((x) => x.id === id);
    if (w === undefined) return;
    if (!w.minimized && s.focusedId === id) s.minimize(id);
    else s.focus(id);
  },

  toggleMaximize: (id) =>
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== id) return w;
        if (w.maximized) {
          const r = w.restore ?? cascadePosition({ w: w.w, h: w.h }, s.viewport, 0);
          return { ...w, ...clampRect(r, s.viewport, w.minSize), maximized: false, restore: null };
        }
        return {
          ...w,
          restore: { x: w.x, y: w.y, w: w.w, h: w.h },
          ...rectForZone("top", s.viewport),
          maximized: true,
        };
      }),
    })),

  moveTo: (id, x, y) =>
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== id) return w;
        // 최대화/스냅 상태에서 끌면 원래 크기로 돌아간다
        const base = w.maximized || w.restore !== null ? (w.restore ?? w) : w;
        return {
          ...w,
          ...clampRect({ x, y, w: base.w, h: base.h }, s.viewport, w.minSize),
          maximized: false,
          restore: null,
        };
      }),
    })),

  setRect: (id, r) =>
    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === id
          ? { ...w, ...clampRect(r, s.viewport, w.minSize), maximized: false, restore: null }
          : w,
      ),
    })),

  snap: (id, zone) =>
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== id) return w;
        const restore = w.restore ?? { x: w.x, y: w.y, w: w.w, h: w.h };
        return { ...w, ...rectForZone(zone, s.viewport), maximized: zone === "top", restore };
      }),
    })),

  setTitle: (id, title) =>
    set((s) => ({
      windows: s.windows.map((w) => (w.id === id && w.title !== title ? { ...w, title } : w)),
    })),

  hydrate: (saved, specs) => {
    const s = get();
    const windows: WindowState[] = [];
    let z = s.nextZ;
    for (const item of saved) {
      const spec = specs.get(item.appId);
      if (spec === undefined) continue;
      if (spec.singleton === true && windows.some((w) => w.appId === spec.appId)) continue;
      const minSize = spec.minSize ?? MIN_DEFAULT;
      const rect = item.maximized
        ? rectForZone("top", s.viewport)
        : clampRect(item, s.viewport, minSize);
      windows.push({
        id: newId(spec.appId),
        appId: spec.appId,
        title: spec.title,
        ...rect,
        z: z++,
        minimized: item.minimized,
        maximized: item.maximized,
        restore: item.maximized ? clampRect(item, s.viewport, minSize) : null,
        minSize,
        params: item.params,
      });
    }
    set({ windows, nextZ: z, focusedId: topVisible(windows)?.id ?? null });
  },

  serialize: () =>
    get()
      .windows.toSorted((a, b) => a.z - b.z)
      .map((w) => {
        const r = w.maximized && w.restore !== null ? w.restore : w;
        return {
          appId: w.appId,
          x: r.x,
          y: r.y,
          w: r.w,
          h: r.h,
          minimized: w.minimized,
          maximized: w.maximized,
          params: w.params,
        };
      }),

  reset: () => set({ windows: [], focusedId: null, nextZ: 1 }),
}));
