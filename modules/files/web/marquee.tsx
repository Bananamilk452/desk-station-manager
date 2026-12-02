import { useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { useFiles } from "./context.tsx";
import { boxSelect, emptySelection, type Rect } from "./selection.ts";

// 드래그 박스 선택 (T2.16). 빈 곳에서 끌기 시작하면 박스와 겹치는 항목을 선택한다.

export function useMarquee(containerRef: RefObject<HTMLElement | null>) {
  const files = useFiles();
  const [box, setBox] = useState<Rect | null>(null);
  const start = useRef<{ x: number; y: number; base: ReadonlySet<string> } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest("[data-path]") != null || target?.closest("button,input,a") != null) return;
    const el = containerRef.current;
    if (el === null) return;
    const toggle = e.ctrlKey || e.metaKey || e.shiftKey;
    const base = toggle ? files.selection.selected : new Set<string>();
    if (!toggle) files.setSelection(emptySelection);
    start.current = { x: e.clientX, y: e.clientY, base };
    el.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      const s = start.current;
      if (s === null) return;
      const r: Rect = {
        left: Math.min(s.x, ev.clientX),
        top: Math.min(s.y, ev.clientY),
        right: Math.max(s.x, ev.clientX),
        bottom: Math.max(s.y, ev.clientY),
      };
      if (r.right - r.left < 4 && r.bottom - r.top < 4) return;
      setBox(r);
      const items = [...el.querySelectorAll<HTMLElement>("[data-path]")].map((node) => {
        const b = node.getBoundingClientRect();
        return {
          path: node.dataset["path"] ?? "",
          rect: { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
        };
      });
      files.setSelection(boxSelect(items, r, s.base));
    };
    const onUp = () => {
      start.current = null;
      setBox(null);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const overlay =
    box === null ? null : (
      <div
        className="pointer-events-none fixed z-50 rounded-sm border border-primary bg-primary/15"
        style={{
          left: box.left,
          top: box.top,
          width: box.right - box.left,
          height: box.bottom - box.top,
        }}
        data-testid="marquee"
      />
    );
  return { onPointerDown, overlay };
}
