import { apiRequest } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { Toaster } from "@desk/ui/components/sonner";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@desk/ui/components/tooltip";
import { cn } from "@desk/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { LayoutDashboardIcon, MoonIcon, SearchIcon, SunIcon } from "lucide-react";
import { useDashboardStore } from "./dashboard/store.ts";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useShallow } from "zustand/react/shallow";
import { fetchHealth } from "../api/client.ts";
import { modulesQuery } from "../api/queries.ts";
import { resolveTheme, useThemeStore } from "../lib/theme.ts";
import { webModuleMap } from "../modules/registry.ts";
import { HttpBanner } from "./HttpBanner.tsx";
import { OfflineBanner, useUpdateToast } from "./PwaStatus.tsx";
import { openApp } from "./host.ts";
import { Launcher } from "./Launcher.tsx";
import { parseAppLink } from "./links.ts";
import { useSpotlightStore } from "./spotlight/store.ts";
import { useShellLayout } from "./layout.ts";
import { useShellPrefs } from "./shell-kind.ts";
import { NotificationCenter } from "./notifications/NotificationCenter.tsx";
import { useNotificationStream } from "./notifications/stream.ts";
import { ReauthDialog } from "./reauth.tsx";
import { rectForZone, type SnapZone } from "./windows/geometry.ts";
import { useWindowStore } from "./windows/store.ts";
import { WindowFrame } from "./windows/WindowFrame.tsx";

// 스포트라이트는 처음 열 때 로드한다 (T9.2): 자연어 날짜 파서, 퍼지 검색, 계산기가 첫 화면 번들에서 빠진다.
const Spotlight = lazy(() =>
  import("./spotlight/Spotlight.tsx").then((m) => ({ default: m.Spotlight })),
);
// 바탕화면 위젯 (T12.16): 그리드 라이브러리와 위젯은 별도 청크로 지연 로드한다 (ADR 051)
const Dashboard = lazy(() => import("./dashboard/Dashboard.tsx"));

// 모바일 셸 (T13.2, T13.3): 좁은 화면/터치 기기에서만 받는다
const MobileShell = lazy(() => import("./mobile/MobileShell.tsx"));

export function LazySpotlight({ onLogout }: { onLogout: () => void }) {
  const open = useSpotlightStore((s) => s.open);
  const [loaded, setLoaded] = useState(open);
  if (open && !loaded) setLoaded(true);
  if (!loaded) return null;
  return (
    <Suspense fallback={null}>
      <Spotlight onLogout={onLogout} />
    </Suspense>
  );
}

/**
 * 셸 경로 컴포넌트 (router.tsx에서 lazyRouteComponent로 로드). 화면 폭/터치와 설정으로 데스크톱/모바일 셸을 고른다
 * (T13.2). 두 셸은 같은 창 스토어와 앱 컴포넌트를 쓴다.
 */
export function ShellRoute() {
  const location = useLocation();
  const link = location.pathname.startsWith("/app/") ? location.href : undefined;
  const layoutReady = useShellLayout();
  const kind = useShellPrefs((s) => s.kind);
  if (kind === "mobile")
    return (
      <Suspense fallback={null}>
        <MobileShell initialLink={link} layoutReady={layoutReady} />
      </Suspense>
    );
  return <Desktop initialLink={link} layoutReady={layoutReady} />;
}

export function Desktop({
  initialLink,
  layoutReady,
}: {
  initialLink?: string | undefined;
  layoutReady: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const modules = useQuery(modulesQuery);
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => fetchHealth(),
    refetchInterval: 30_000,
  });
  const { windows, focusedId } = useWindowStore(
    useShallow((s) => ({ windows: s.windows, focusedId: s.focusedId })),
  );
  const theme = useThemeStore((s) => s.preference);
  const dashEditing = useDashboardStore((s) => s.editing);
  const areaRef = useRef<HTMLElement>(null);
  const [snapPreview, setSnapPreview] = useState<SnapZone>(null);

  const openLink = useCallback((link: string) => {
    const target = parseAppLink(link);
    if (target !== null) openApp(target.appId, target.params);
  }, []);

  const logout = useCallback(() => {
    useWindowStore.getState().reset();
    queryClient.clear();
    void navigate({ to: "/login" });
  }, [navigate, queryClient]);

  useNotificationStream({ onOpenLink: openLink, onLogout: logout });
  useUpdateToast();

  // 스포트라이트 단축키 (T5.13): 기본 Ctrl+K / Alt+Space, 설정 > 일반에서 바꾼다. 입력 칸 안에서도 동작한다
  const hotkeys = useSpotlightStore((s) => s.hotkeys);
  useHotkeys(hotkeys, () => useSpotlightStore.getState().toggle(), {
    enableOnFormTags: true,
    enableOnContentEditable: true,
    preventDefault: true,
  });

  // 딥링크 (/app/<id>) 처리: 레이아웃 복원 뒤에 연다
  useEffect(() => {
    if (!layoutReady || initialLink === undefined) return;
    openLink(initialLink);
    void navigate({ to: "/", replace: true });
  }, [layoutReady, initialLink, openLink, navigate]);

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (el === null) return undefined;
    const ro = new ResizeObserver(() =>
      useWindowStore.getState().setViewport({ w: el.clientWidth, h: el.clientHeight }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const doLogout = async () => {
    await apiRequest("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    logout();
  };

  const status = health.isError ? "down" : (health.data?.status ?? "loading");
  const viewport = useWindowStore((s) => s.viewport);
  const preview = snapPreview === null ? null : rectForZone(snapPreview, viewport);
  const dark = resolveTheme(theme) === "dark";

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-full flex-col bg-gradient-to-br from-desktop-from via-desktop-via to-desktop-to text-foreground">
        <HttpBanner />
        <OfflineBanner />
        <main ref={areaRef} data-testid="desktop" className="relative flex-1 overflow-hidden">
          <SakuraPetals />
          {layoutReady && (
            <Suspense fallback={null}>
              <Dashboard />
            </Suspense>
          )}
          {preview !== null && (
            <div
              className="pointer-events-none absolute rounded-xl border-2 border-primary/60 bg-primary/15 transition-all"
              style={{
                left: preview.x,
                top: preview.y,
                width: preview.w,
                height: preview.h,
                zIndex: 99999,
              }}
              data-testid="snap-preview"
            />
          )}
          {windows.map((w) => (
            <WindowFrame
              key={w.id}
              win={w}
              focused={w.id === focusedId}
              onSnapPreview={setSnapPreview}
            />
          ))}
        </main>
        <footer
          data-testid="taskbar"
          className="flex h-12 shrink-0 items-center gap-1.5 border-t bg-background/75 px-2 backdrop-blur-md"
        >
          <Launcher modules={modules.data ?? []} onLogout={() => void doLogout()} />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="스포트라이트 검색"
                data-testid="spotlight-button"
                onClick={() => useSpotlightStore.getState().show()}
              >
                <SearchIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              검색 ({hotkeys.map((k) => k.replace("+", " + ")).join(", ")})
            </TooltipContent>
          </Tooltip>
          <div className="mx-1 h-6 w-px bg-border" />
          <nav className="flex min-w-0 flex-1 gap-1 overflow-x-auto" aria-label="실행 중인 창">
            {windows.map((w) => (
              <button
                key={w.id}
                type="button"
                data-testid="taskbar-item"
                onClick={() => useWindowStore.getState().toggleFromTaskbar(w.id)}
                className={cn(
                  "flex h-9 max-w-48 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors hover:bg-accent",
                  w.id === focusedId && !w.minimized
                    ? "bg-accent font-medium text-accent-foreground"
                    : "text-muted-foreground",
                  w.minimized && "opacity-60",
                )}
                aria-pressed={w.id === focusedId && !w.minimized}
              >
                <span>{webModuleMap.get(w.appId)?.manifest.icon}</span>
                <span className="truncate">{w.title}</span>
              </button>
            ))}
          </nav>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={dashEditing ? "secondary" : "ghost"}
                size="icon"
                aria-label="위젯 편집"
                aria-pressed={dashEditing}
                data-testid="dashboard-edit"
                onClick={() => {
                  // 편집할 때는 창을 내려 위젯이 보이게 한다
                  if (!dashEditing)
                    for (const w of useWindowStore.getState().windows)
                      if (!w.minimized) useWindowStore.getState().minimize(w.id);
                  useDashboardStore.getState().setEditing(!dashEditing);
                }}
              >
                <LayoutDashboardIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>바탕화면 위젯 편집</TooltipContent>
          </Tooltip>
          <Button
            variant="ghost"
            size="icon"
            aria-label={dark ? "라이트 테마로" : "다크 테마로"}
            onClick={() => useThemeStore.getState().setPreference(dark ? "light" : "dark")}
          >
            {dark ? <SunIcon /> : <MoonIcon />}
          </Button>
          <NotificationCenter onOpenLink={openLink} />
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                data-testid="health"
                data-status={status}
                className={cn(
                  "mx-2 inline-block size-2.5 rounded-full",
                  status === "ok" && "bg-emerald-400",
                  status === "degraded" && "bg-amber-400",
                  status === "down" && "bg-destructive",
                  status === "loading" && "bg-muted-foreground",
                )}
              />
            </TooltipTrigger>
            <TooltipContent>
              서버 상태: {status}
              {health.data ? ` (v${health.data.version})` : ""}
            </TooltipContent>
          </Tooltip>
          <Clock />
        </footer>
        <ReauthDialog />
        <LazySpotlight onLogout={() => void doLogout()} />
        <Toaster theme={theme} position="bottom-right" richColors={false} offset={{ bottom: 60 }} />
      </div>
    </TooltipProvider>
  );
}

export function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return (
    <time className="pr-1 text-right text-xs leading-tight tabular-nums text-muted-foreground">
      {now.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}
      <br />
      {now.toLocaleDateString("ko-KR", { month: "short", day: "numeric", weekday: "short" })}
    </time>
  );
}

/** 바탕화면 장식: 벚꽃잎 몇 장 (사쿠라 기본 테마) */
function SakuraPetals() {
  return (
    <div className="pointer-events-none absolute inset-0 opacity-40" aria-hidden>
      {[
        [8, 12, 1.1, 20],
        [22, 70, 0.8, 140],
        [41, 30, 1.4, 75],
        [63, 82, 0.9, 210],
        [78, 18, 1.2, 300],
        [90, 58, 0.7, 40],
        [52, 55, 0.6, 180],
      ].map(([x = 0, y = 0, s = 1, r = 0], i) => (
        <svg
          key={i}
          viewBox="-10 -27 20 28"
          className="absolute size-10 fill-primary/50"
          style={{ left: `${x}%`, top: `${y}%`, transform: `rotate(${r}deg) scale(${s})` }}
        >
          <path d="M0 0C-9-10-6-24 0-26C6-24 9-10 0 0Z" />
        </svg>
      ))}
    </div>
  );
}
