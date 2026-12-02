// 창 위치/크기 계산 (T1.44, T1.45). 순수 함수로 두고 단위 테스트한다.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

export type SnapZone = "left" | "right" | "top" | null;

/** 가장자리에서 이 거리(px) 안으로 끌면 스냅한다 */
export const SNAP_THRESHOLD = 12;
/** 제목 표시줄이 화면 밖으로 완전히 나가지 않게 남길 최소 폭 */
const KEEP_VISIBLE = 80;

/** 포인터 위치로 스냅 구역을 정한다. 위쪽 = 최대화, 좌/우 = 반쪽 */
export function snapZoneAt(px: number, py: number, viewport: Size): SnapZone {
  if (py <= SNAP_THRESHOLD) return "top";
  if (px <= SNAP_THRESHOLD) return "left";
  if (px >= viewport.w - SNAP_THRESHOLD) return "right";
  return null;
}

export function rectForZone(zone: Exclude<SnapZone, null>, viewport: Size): Rect {
  const half = Math.round(viewport.w / 2);
  if (zone === "left") return { x: 0, y: 0, w: half, h: viewport.h };
  if (zone === "right") return { x: half, y: 0, w: viewport.w - half, h: viewport.h };
  return { x: 0, y: 0, w: viewport.w, h: viewport.h };
}

/** 창을 화면 안에 붙잡아 둔다. 크기는 최소/화면 크기 사이로, 위치는 제목 표시줄이 보이도록 */
export function clampRect(r: Rect, viewport: Size, min: Size): Rect {
  const w = Math.max(min.w, Math.min(r.w, viewport.w));
  const h = Math.max(min.h, Math.min(r.h, viewport.h));
  const x = Math.min(Math.max(r.x, KEEP_VISIBLE - w), viewport.w - KEEP_VISIBLE);
  const y = Math.min(Math.max(r.y, 0), Math.max(0, viewport.h - 32));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** 가장자리 리사이즈: 시작 사각형과 이동량으로 새 사각형을 만든다. 최소 크기를 지키고 반대쪽 변은 고정한다. */
export function resizeRect(start: Rect, edge: ResizeEdge, dx: number, dy: number, min: Size): Rect {
  let { x, y, w, h } = start;
  if (edge.includes("e")) w = Math.max(min.w, start.w + dx);
  if (edge.includes("s")) h = Math.max(min.h, start.h + dy);
  if (edge.includes("w")) {
    w = Math.max(min.w, start.w - dx);
    x = start.x + start.w - w;
  }
  if (edge.includes("n")) {
    h = Math.max(min.h, start.h - dy);
    y = start.y + start.h - h;
  }
  return { x, y, w, h };
}

/** 새 창 위치: 화면 가운데 근처에서 열린 창 수만큼 비켜 놓는다 (cascade) */
export function cascadePosition(size: Size, viewport: Size, index: number): Rect {
  const step = 32;
  const offset = (index % 8) * step;
  const w = Math.min(size.w, viewport.w);
  const h = Math.min(size.h, viewport.h);
  const x = Math.max(0, Math.round((viewport.w - w) / 2) - 3 * step + offset);
  const y = Math.max(0, Math.round((viewport.h - h) / 2) - 3 * step + offset);
  return { x, y, w, h };
}
