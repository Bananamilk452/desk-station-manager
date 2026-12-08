import * as React from "react";
import { cn } from "@desk/ui/lib/utils";
import { Loader2Icon, ArrowDownIcon } from "lucide-react";

// 당겨서 새로고침 (T13.5). 손가락이 닿은 곳에서 가장 가까운 스크롤 영역이 맨 위일 때만 당길 수 있다.
// 앱마다 스크롤 영역이 따로 있어서 바깥 요소 하나의 scrollTop으로는 판단할 수 없기 때문이다.

const THRESHOLD = 72;
const MAX_PULL = 120;

/** 이 요소에서 바깥 쪽으로 올라가며 세로 스크롤이 가능한 요소가 모두 맨 위인가 */
export function atScrollTop(target: Element | null, boundary: Element): boolean {
  let el: Element | null = target;
  while (el !== null && el !== boundary.parentElement) {
    if (el instanceof HTMLElement && el.scrollHeight > el.clientHeight + 1) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollTop > 0) return false;
    }
    el = el.parentElement;
  }
  return true;
}

function PullToRefresh({
  onRefresh,
  disabled = false,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "onRefresh"> & {
  onRefresh: () => Promise<unknown> | void;
  disabled?: boolean;
}) {
  const [pull, setPull] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const start = React.useRef<{ y: number; x: number; ok: boolean } | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (disabled || busy || t === undefined || e.touches.length > 1 || ref.current === null) {
      start.current = null;
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    start.current = { y: t.clientY, x: t.clientX, ok: atScrollTop(target, ref.current) };
  };
  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const s = start.current;
    const t = e.touches[0];
    if (s === null || !s.ok || t === undefined) return;
    const dy = t.clientY - s.y;
    // 가로로 더 많이 움직이면(스와이프, 가로 스크롤) 당기기가 아니다
    if (dy <= 0 || Math.abs(t.clientX - s.x) > dy) {
      if (pull !== 0) setPull(0);
      return;
    }
    setPull(Math.min(MAX_PULL, dy * 0.5));
  };
  const onTouchEnd = () => {
    const reached = pull >= THRESHOLD * 0.75;
    start.current = null;
    setPull(0);
    if (!reached) return;
    setBusy(true);
    void Promise.resolve()
      .then(onRefresh)
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };

  const shown = busy ? 40 : pull;
  return (
    <div
      ref={ref}
      data-slot="pull-to-refresh"
      className={cn("relative", className)}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      {...props}
    >
      <div
        aria-hidden={!busy}
        role={busy ? "status" : undefined}
        aria-label={busy ? "새로고침 중" : undefined}
        className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center"
        style={{ transform: `translateY(${shown - 36}px)`, opacity: shown > 0 ? 1 : 0 }}
      >
        <span className="flex size-8 items-center justify-center rounded-full border bg-background shadow">
          {busy ? (
            <Loader2Icon className="size-4 animate-spin text-primary" />
          ) : (
            <ArrowDownIcon
              className="size-4 text-primary transition-transform"
              style={{ transform: pull >= THRESHOLD * 0.75 ? "rotate(180deg)" : undefined }}
            />
          )}
        </span>
      </div>
      {children}
    </div>
  );
}

export { PullToRefresh };
