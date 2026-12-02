import type { FileEntry } from "../shared/types.ts";

// 다중 선택 (T2.16): 클릭, Ctrl/⌘ 토글, Shift 범위, 드래그 박스. 순수 함수라 테스트하기 쉽다.

export interface Selection {
  selected: ReadonlySet<string>;
  /** Shift 범위의 기준점 */
  anchor: string | null;
}

export const emptySelection: Selection = { selected: new Set(), anchor: null };

export function clickSelect(
  sel: Selection,
  order: readonly string[],
  path: string,
  mods: { shift: boolean; toggle: boolean },
): Selection {
  if (mods.shift && sel.anchor !== null) {
    const a = order.indexOf(sel.anchor);
    const b = order.indexOf(path);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const range = order.slice(lo, hi + 1);
      const next = mods.toggle ? new Set([...sel.selected, ...range]) : new Set(range);
      return { selected: next, anchor: sel.anchor };
    }
  }
  if (mods.toggle) {
    const next = new Set(sel.selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return { selected: next, anchor: path };
  }
  return { selected: new Set([path]), anchor: path };
}

/** 키보드 위/아래 이동 */
export function moveSelection(
  sel: Selection,
  order: readonly string[],
  delta: number,
  extend: boolean,
): Selection {
  if (order.length === 0) return sel;
  const current = sel.anchor === null ? -1 : order.indexOf(sel.anchor);
  const lastSelected = [...sel.selected].at(-1);
  const from = extend && lastSelected !== undefined ? order.indexOf(lastSelected) : current;
  const nextIndex = Math.max(
    0,
    Math.min(order.length - 1, from < 0 ? (delta > 0 ? 0 : order.length - 1) : from + delta),
  );
  const target = order[nextIndex];
  if (target === undefined) return sel;
  if (extend && sel.anchor !== null) {
    const a = order.indexOf(sel.anchor);
    const [lo, hi] = a < nextIndex ? [a, nextIndex] : [nextIndex, a];
    return { selected: new Set(order.slice(lo, hi + 1)), anchor: sel.anchor };
  }
  return { selected: new Set([target]), anchor: target };
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** 드래그 박스: 박스와 겹치는 항목 (base는 Ctrl을 누르고 시작했을 때 기존 선택) */
export function boxSelect(
  items: ReadonlyArray<{ path: string; rect: Rect }>,
  box: Rect,
  base: ReadonlySet<string>,
): Selection {
  const next = new Set(base);
  let last: string | null = null;
  for (const it of items) {
    if (intersects(it.rect, box)) {
      next.add(it.path);
      last = it.path;
    }
  }
  return { selected: next, anchor: last };
}

export type SortKey = "name" | "mtime" | "size" | "type";
export type SortDir = "asc" | "desc";

const collator = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });

/** 폴더 먼저, 그다음 키 순서 */
export function sortEntries(
  entries: readonly FileEntry[],
  key: SortKey,
  dir: SortDir,
): FileEntry[] {
  const sign = dir === "asc" ? 1 : -1;
  return entries.toSorted((a, b) => {
    const ad = a.type === "dir" ? 0 : 1;
    const bd = b.type === "dir" ? 0 : 1;
    if (ad !== bd) return ad - bd;
    let c = 0;
    if (key === "mtime") c = a.mtime - b.mtime;
    else if (key === "size") c = a.size - b.size;
    else if (key === "type") c = collator.compare(a.ext, b.ext);
    if (c === 0) c = collator.compare(a.name, b.name);
    return c * sign;
  });
}
