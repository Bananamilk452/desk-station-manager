import { HostContext, type AppProps } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { Spinner } from "@desk/ui/components/spinner";
import { cn } from "@desk/ui/lib/utils";
import { CopyIcon, MinusIcon, SquareIcon, XIcon } from "lucide-react";
import {
  Component,
  lazy,
  memo,
  Suspense,
  useRef,
  type ComponentType,
  type LazyExoticComponent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { webModuleMap } from "../../modules/registry.ts";
import { hostApi } from "../host.ts";
import { resizeRect, snapZoneAt, type ResizeEdge, type SnapZone } from "./geometry.ts";
import { useWindowStore, type WindowState } from "./store.ts";

// 창 프레임 (T1.45, T1.48): 제목 표시줄 드래그, 8방향 리사이즈, 가장자리 스냅, 창 단위 에러 바운더리, 앱 lazy 로딩.

const lazyCache = new Map<string, LazyExoticComponent<ComponentType<AppProps>>>();
/** 앱 lazy 컴포넌트 (모바일 셸도 같은 것을 쓴다) */
export function appComponent(appId: string) {
  let c = lazyCache.get(appId);
  if (c === undefined) {
    const entry = webModuleMap.get(appId)?.entry;
    c = lazy(entry ?? (() => Promise.reject(new Error(`앱 코드가 없습니다: ${appId}`))));
    lazyCache.set(appId, c);
  }
  return c;
}

export class WindowErrorBoundary extends Component<
  { children: ReactNode; appName: string },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (this.state.error !== null) {
      return (
        <div
          className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
          role="alert"
        >
          <p className="text-sm font-medium">{this.props.appName} 앱에서 오류가 발생했습니다</p>
          <pre className="max-w-full overflow-auto rounded bg-muted p-2 text-xs text-muted-foreground">
            {this.state.error.message}
          </pre>
          <Button variant="outline" size="sm" onClick={() => this.setState({ error: null })}>
            다시 시도
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

const EDGES: Array<{ edge: ResizeEdge; className: string }> = [
  { edge: "n", className: "top-0 left-2 right-2 h-1.5 cursor-ns-resize" },
  { edge: "s", className: "bottom-0 left-2 right-2 h-1.5 cursor-ns-resize" },
  { edge: "e", className: "right-0 top-2 bottom-2 w-1.5 cursor-ew-resize" },
  { edge: "w", className: "left-0 top-2 bottom-2 w-1.5 cursor-ew-resize" },
  { edge: "ne", className: "top-0 right-0 size-3 cursor-nesw-resize" },
  { edge: "nw", className: "top-0 left-0 size-3 cursor-nwse-resize" },
  { edge: "se", className: "bottom-0 right-0 size-3 cursor-nwse-resize" },
  { edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
];

export const WindowFrame = memo(function WindowFrame({
  win,
  focused,
  onSnapPreview,
}: {
  win: WindowState;
  focused: boolean;
  onSnapPreview: (zone: SnapZone) => void;
}) {
  const store = useWindowStore.getState;
  const frameRef = useRef<HTMLDivElement>(null);
  const App = appComponent(win.appId);
  const icon = webModuleMap.get(win.appId)?.manifest.icon ?? "🪟";

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target instanceof HTMLElement && e.target.closest("button") !== null))
      return;
    store().focus(win.id);
    const parent = frameRef.current?.parentElement?.getBoundingClientRect();
    const originX = parent?.left ?? 0;
    const originY = parent?.top ?? 0;
    const grabX = e.clientX - win.x;
    const grabY = e.clientY - win.y;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let zone: SnapZone = null;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 3) return;
      moved = true;
      const vp = store().viewport;
      const current = store().windows.find((w) => w.id === win.id);
      // 최대화 상태에서 끌기 시작하면 원래 크기로 돌리면서 포인터 아래에 둔다
      const width = current?.restore?.w ?? current?.w ?? win.w;
      const ratio = win.w > 0 ? grabX / win.w : 0.5;
      const x =
        win.maximized || win.restore !== null
          ? ev.clientX - originX - ratio * width
          : ev.clientX - grabX;
      store().moveTo(win.id, x, ev.clientY - grabY);
      zone = snapZoneAt(ev.clientX - originX, ev.clientY - originY, vp);
      onSnapPreview(zone);
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      onSnapPreview(null);
      if (zone !== null) store().snap(win.id, zone);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  const startResize = (edge: ResizeEdge) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store().focus(win.id);
    const start = { x: win.x, y: win.y, w: win.w, h: win.h };
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      store().setRect(
        win.id,
        resizeRect(start, edge, ev.clientX - e.clientX, ev.clientY - e.clientY, win.minSize),
      );
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={frameRef}
      role="dialog"
      aria-label={win.title}
      data-testid="window"
      data-app={win.appId}
      data-focused={focused}
      className={cn(
        "absolute flex flex-col overflow-hidden border bg-card text-card-foreground shadow-xl",
        win.maximized ? "rounded-none" : "rounded-xl",
        focused ? "shadow-primary/20 ring-1 ring-primary/30" : "opacity-95",
        win.minimized && "hidden",
      )}
      style={{ left: win.x, top: win.y, width: win.w, height: win.h, zIndex: win.z }}
      onPointerDownCapture={() => store().focus(win.id)}
    >
      <div
        className={cn(
          "flex h-9 shrink-0 cursor-default items-center gap-2 border-b px-2 select-none",
          focused ? "bg-secondary" : "bg-muted/60",
        )}
        onPointerDown={startDrag}
        onDoubleClick={() => store().toggleMaximize(win.id)}
        data-testid="window-titlebar"
      >
        <span className="text-base leading-none">{icon}</span>
        <span className="flex-1 truncate text-sm font-medium">{win.title}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="최소화"
          onClick={() => store().minimize(win.id)}
        >
          <MinusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={win.maximized ? "이전 크기로" : "최대화"}
          onClick={() => store().toggleMaximize(win.id)}
        >
          {win.maximized ? <CopyIcon /> : <SquareIcon />}
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="닫기"
          className="hover:bg-destructive/15 hover:text-destructive"
          onClick={() => store().close(win.id)}
        >
          <XIcon />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto">
        <HostContext.Provider value={hostApi}>
          <WindowErrorBoundary appName={win.title}>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Spinner className="size-6 text-primary" />
                </div>
              }
            >
              <App windowId={win.id} params={win.params} />
            </Suspense>
          </WindowErrorBoundary>
        </HostContext.Provider>
      </div>
      {!win.maximized &&
        EDGES.map(({ edge, className }) => (
          <div
            key={edge}
            className={cn("absolute z-10", className)}
            onPointerDown={startResize(edge)}
            aria-hidden
          />
        ))}
    </div>
  );
});
