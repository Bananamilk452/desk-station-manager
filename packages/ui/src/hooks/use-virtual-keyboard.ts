import { useEffect } from "react";

// 가상 키보드 (T13.5). 안드로이드 Chrome은 viewport `interactive-widget=resizes-content`로 레이아웃이 줄지만,
// iOS Safari는 줄지 않고 visualViewport만 바뀐다. 두 경우 모두 보이는 높이를 CSS 변수로 내려 셸 높이를 맞추고,
// 입력 칸에 포커스가 가면 보이는 위치로 스크롤한다.
//   --vvh: 보이는 화면 높이, --keyboard-inset: 키보드가 가린 높이

export function keyboardInset(layoutHeight: number, vv: { height: number; offsetTop: number }) {
  return Math.max(0, Math.round(layoutHeight - vv.height - vv.offsetTop));
}

function isEditable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return (
    el instanceof HTMLInputElement &&
    !["button", "checkbox", "radio", "submit", "reset", "file", "range", "color"].includes(el.type)
  );
}

export function useVirtualKeyboard(enabled = true): void {
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return undefined;
    const root = document.documentElement;
    const vv = window.visualViewport;
    const update = () => {
      if (vv === null || vv === undefined) {
        root.style.setProperty("--vvh", `${window.innerHeight}px`);
        root.style.setProperty("--keyboard-inset", "0px");
        return;
      }
      root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
      root.style.setProperty("--keyboard-inset", `${keyboardInset(window.innerHeight, vv)}px`);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onFocus = (e: FocusEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!isEditable(el)) return;
      // 키보드가 올라온 뒤에 위치를 잡는다
      clearTimeout(timer);
      timer = setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", onFocus);
    return () => {
      clearTimeout(timer);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", onFocus);
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--keyboard-inset");
    };
  }, [enabled]);
}
