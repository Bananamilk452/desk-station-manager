import { apiRequest, HostContext, type HostApi } from "@desk/module-sdk/web";
import { MOBILE_HOME_ID } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { PullToRefresh } from "@desk/ui/components/pull-to-refresh";
import { Toaster } from "@desk/ui/components/sonner";
import { Spinner } from "@desk/ui/components/spinner";
import { useVirtualKeyboard } from "@desk/ui/hooks/use-virtual-keyboard";
import { cn } from "@desk/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BellIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  HomeIcon,
  LayoutDashboardIcon,
  MonitorSmartphoneIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  createElement,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { modulesQuery } from "../../api/queries.ts";
import { useThemeStore } from "../../lib/theme.ts";
import { webModuleMap } from "../../modules/registry.ts";
import { backStack } from "../back.ts";
import { useDashboardStore } from "../dashboard/store.ts";
import { LazySpotlight } from "../Desktop.tsx";
import { hostApi, openApp } from "../host.ts";
import { parseAppLink } from "../links.ts";
import {
  NotificationPanel,
  UnreadBadge,
  useUnreadCount,
} from "../notifications/NotificationCenter.tsx";
import { useNotificationStream } from "../notifications/stream.ts";
import { OfflineBanner, useUpdateToast } from "../PwaStatus.tsx";
import { ReauthDialog } from "../reauth.tsx";
import { refreshHandler } from "../refresh.ts";
import { useShellPrefs } from "../shell-kind.ts";
import { useSpotlightStore } from "../spotlight/store.ts";
import { appComponent, WindowErrorBoundary } from "../windows/WindowFrame.tsx";
import { useWindowStore, type WindowState } from "../windows/store.ts";
import { MoreSheet } from "./MoreSheet.tsx";
import { appsToUnmount, maxMountedApps } from "./rules.ts";

// 모바일 셸 (SPEC 7.15.1, T13.3~T13.5, ADR 052)
// - 앱 하나를 전체 화면으로. 하단 내비게이션: 고정 앱 4개(기기별 편집) + 더보기(전체 앱, 최근 앱, 알림 센터, 설정).
// - 최근 앱은 마운트한 채로 두고(상태 유지) 가려 둔다. 기기 메모리에 맞춘 개수를 넘으면 오래된 앱부터 닫는다(언마운트).
// - 화면 단계(앱 열기, 시트, 앱 안 목록 → 상세)는 브라우저 히스토리와 맞춘다 (back.ts).
// - 안전 영역, 가상 키보드(보이는 높이에 맞춤), 당겨서 새로고침은 셸이 공통으로 처리한다.

const Dashboard = lazy(() => import("../dashboard/Dashboard.tsx"));

function deviceMemory(): number | undefined {
  if (typeof navigator === "undefined" || !("deviceMemory" in navigator)) return undefined;
  const v = navigator.deviceMemory;
  return typeof v === "number" ? v : undefined;
}

/** 모바일 셸의 화면 단계 하나를 히스토리에 쌓는다 */
function useShellStep(active: boolean, onBack: () => void) {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!active) return undefined;
    return backStack.push(() => latest.current());
  }, [active]);
}

/** 앱에서 다른 앱을 열면 뒤로 가기로 원래 앱에 돌아온다 */
interface AppReturn {
  key: number;
  from: string;
}

function ReturnStep({ onBack }: { onBack: () => void }) {
  useShellStep(true, onBack);
  return null;
}

type Overlay = "none" | "more" | "notifications";

function MobileApp({ win, visible }: { win: WindowState; visible: boolean }) {
  const [epoch, setEpoch] = useState(0);
  const [noticeClosed, setNoticeClosed] = useState(false);
  const manifest = webModuleMap.get(win.appId)?.manifest;
  const basic = manifest?.app?.mobile !== "full";
  const refresh = async () => {
    const fn = refreshHandler(win.id);
    if (fn === undefined) setEpoch((n) => n + 1);
    else await fn();
  };
  return (
    <section
      className={cn("absolute inset-0 flex flex-col bg-card", !visible && "hidden")}
      aria-hidden={!visible}
      aria-label={win.title}
      data-testid="mobile-app"
      data-app={win.appId}
      data-visible={visible}
    >
      {basic && !noticeClosed && (
        <div
          className="flex shrink-0 items-center gap-2 border-b bg-secondary/60 px-3 py-2 text-xs"
          role="note"
          data-testid="mobile-basic-notice"
        >
          <MonitorSmartphoneIcon className="size-4 shrink-0 text-primary" />
          <span className="flex-1">
            이 앱은 아직 좁은 화면용 레이아웃이 없습니다. 데스크톱에서 여는 것을 권장합니다.
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="안내 닫기"
            onClick={() => setNoticeClosed(true)}
          >
            <XIcon />
          </Button>
        </div>
      )}
      <PullToRefresh className="min-h-0 flex-1" onRefresh={refresh}>
        <div className="relative h-full overflow-auto overscroll-contain">
          <WindowErrorBoundary appName={win.title}>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Spinner className="size-6 text-primary" />
                </div>
              }
            >
              {createElement(appComponent(win.appId), {
                key: epoch,
                windowId: win.id,
                params: win.params,
              })}
            </Suspense>
          </WindowErrorBoundary>
        </div>
      </PullToRefresh>
    </section>
  );
}

export default function MobileShell({
  initialLink,
  layoutReady,
}: {
  initialLink?: string | undefined;
  layoutReady: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const modules = useQuery(modulesQuery);
  const { windows, focusedId } = useWindowStore(
    useShallow((s) => ({ windows: s.windows, focusedId: s.focusedId })),
  );
  const pinned = useShellPrefs((s) => s.pinned);
  const [home, setHome] = useState(true);
  const [overlay, setOverlay] = useState<Overlay>("none");
  const spotlightOpen = useSpotlightStore((s) => s.open);
  const editing = useDashboardStore((s) => s.editing);
  const theme = useThemeStore((s) => s.preference);
  const unread = useUnreadCount();
  useVirtualKeyboard();

  // 히스토리 연동은 모바일 셸에서만 켠다
  useEffect(() => {
    backStack.enable(true);
    return () => backStack.enable(false);
  }, []);

  // 앱이 열리면(런처, 알림 딥링크, 스포트라이트) 그 앱 화면으로. 앱이 모두 닫히면 홈으로
  // (같은 앱을 다시 열어도 z가 올라가므로 id + z로 본다)
  const focusedWin = windows.find((w) => w.id === focusedId) ?? null;
  const focusKey = focusedWin === null ? null : `${focusedWin.id}:${focusedWin.z}`;
  const [seenFocus, setSeenFocus] = useState(focusKey);
  if (focusKey !== seenFocus) {
    setSeenFocus(focusKey);
    setHome(focusKey === null);
  }
  const current = home ? null : focusedWin;
  const showHome = current === null;

  // 메모리: 오래된 앱부터 언마운트
  useEffect(() => {
    for (const id of appsToUnmount(windows, focusedId, maxMountedApps(deviceMemory())))
      useWindowStore.getState().close(id);
  }, [windows, focusedId]);

  // 앱이 연 다른 앱: 뒤로 가면 연 앱으로 돌아간다. 셸에서 직접 앱을 고르면(내비게이션, 홈, 더보기, 알림) 비운다
  const [returns, setReturns] = useState<AppReturn[]>([]);
  const returnSeq = useRef(0);
  const homeRef = useRef(home);
  useEffect(() => {
    homeRef.current = home;
  }, [home]);
  const mobileHost = useMemo<HostApi>(
    () => ({
      ...hostApi,
      openApp: (appId, params) => {
        const from = homeRef.current ? null : useWindowStore.getState().focusedId;
        openApp(appId, params);
        const to = useWindowStore.getState().focusedId;
        if (from === null || to === null || to === from) return;
        const key = ++returnSeq.current;
        setReturns((rs) => [...rs, { key, from }]);
      },
    }),
    [],
  );

  const goHome = useCallback(() => {
    setHome(true);
    setOverlay("none");
    setReturns([]);
    useDashboardStore.getState().setEditing(false);
  }, []);
  useShellStep(!showHome, goHome);
  useShellStep(overlay !== "none", () => setOverlay("none"));
  useShellStep(spotlightOpen, () => useSpotlightStore.getState().hide());

  const returnTo = (r: AppReturn) => {
    setReturns((rs) => rs.filter((x) => x.key !== r.key));
    const st = useWindowStore.getState();
    // 원래 앱이 그새 닫혔으면(메모리 정리) 홈으로
    if (st.windows.some((w) => w.id === r.from)) st.focus(r.from);
    else goHome();
  };

  const openLink = useCallback((link: string) => {
    const t = parseAppLink(link);
    if (t === null) return;
    setOverlay("none");
    setReturns([]);
    openApp(t.appId, t.params);
    setHome(false);
  }, []);

  const logout = useCallback(() => {
    useWindowStore.getState().reset();
    queryClient.clear();
    void navigate({ to: "/login" });
  }, [navigate, queryClient]);
  const doLogout = async () => {
    await apiRequest("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    logout();
  };

  useNotificationStream({ onOpenLink: openLink, onLogout: logout });
  useUpdateToast();

  // 딥링크: 주소를 먼저 /로 바꾼 뒤에 연다 (앱 화면 단계가 바뀐 주소 위에 쌓이도록)
  useEffect(() => {
    if (!layoutReady || initialLink === undefined) return;
    void navigate({ to: "/", replace: true }).then(() => openLink(initialLink));
  }, [layoutReady, initialLink, openLink, navigate]);

  const selectApp = (id: string) => {
    setOverlay("none");
    setReturns([]);
    if (id === MOBILE_HOME_ID) {
      goHome();
      return;
    }
    openApp(id);
    setHome(false);
  };

  const apps = (modules.data ?? []).filter(
    (m) => m.app !== undefined && webModuleMap.get(m.id)?.entry !== undefined,
  );
  const navItems = pinned
    .filter((id) => id === MOBILE_HOME_ID || apps.some((a) => a.id === id))
    .slice(0, 4);
  const activeNav =
    overlay === "more" ? "more" : showHome ? MOBILE_HOME_ID : (current?.appId ?? MOBILE_HOME_ID);
  const title =
    overlay === "notifications"
      ? "알림"
      : overlay === "more"
        ? "더보기"
        : current === null
          ? "홈"
          : current.title;

  return (
    <HostContext.Provider value={mobileHost}>
      {/* 열린 앱 안의 단계보다 먼저 쌓이도록 앞에 둔다 */}
      {returns.map((r) => (
        <ReturnStep key={r.key} onBack={() => returnTo(r)} />
      ))}
      <div
        className="flex h-visual flex-col overflow-hidden bg-gradient-to-br from-desktop-from via-desktop-via to-desktop-to text-foreground"
        data-testid="mobile-shell"
        data-view={overlay !== "none" ? overlay : showHome ? "home" : "app"}
      >
        <header
          className="shrink-0 border-b bg-background/85 pt-safe pr-safe pl-safe backdrop-blur-md"
          data-testid="mobile-topbar"
        >
          <div className="flex h-12 items-center gap-1 px-1.5">
            {showHome && overlay === "none" ? (
              <span className="px-2 text-lg leading-none" aria-hidden>
                🌸
              </span>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                className="touch-target"
                aria-label="뒤로"
                data-testid="mobile-back"
                onClick={() => window.history.back()}
              >
                <ChevronLeftIcon />
              </Button>
            )}
            {current !== null && overlay === "none" && (
              <span className="text-base leading-none" aria-hidden>
                {webModuleMap.get(current.appId)?.manifest.icon}
              </span>
            )}
            <h1
              className="min-w-0 flex-1 truncate px-1 text-base font-semibold"
              data-testid="mobile-title"
            >
              {title}
            </h1>
            {showHome && overlay === "none" && (
              <Button
                variant={editing ? "secondary" : "ghost"}
                size="icon"
                className="touch-target"
                aria-label="위젯 편집"
                aria-pressed={editing}
                data-testid="dashboard-edit"
                onClick={() => useDashboardStore.getState().setEditing(!editing)}
              >
                <LayoutDashboardIcon />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="touch-target"
              aria-label="스포트라이트 검색"
              data-testid="spotlight-button"
              onClick={() => useSpotlightStore.getState().show()}
            >
              <SearchIcon />
            </Button>
            <Button
              variant={overlay === "notifications" ? "secondary" : "ghost"}
              size="icon"
              className="touch-target relative"
              aria-label={`알림 센터 (읽지 않음 ${unread})`}
              data-testid="notification-bell"
              onClick={() => setOverlay(overlay === "notifications" ? "none" : "notifications")}
            >
              <BellIcon />
              <UnreadBadge count={unread} />
            </Button>
          </div>
          <OfflineBanner />
        </header>

        <main className="relative min-h-0 flex-1 pr-safe pl-safe" data-testid="mobile-main">
          <div className={cn("absolute inset-0", !showHome && "hidden")} aria-hidden={!showHome}>
            <PullToRefresh
              className="h-full"
              disabled={editing}
              onRefresh={() => queryClient.invalidateQueries()}
            >
              <div className="h-full overflow-y-auto overscroll-contain" data-testid="mobile-home">
                {layoutReady && (
                  <Suspense fallback={null}>
                    <Dashboard variant="list" />
                  </Suspense>
                )}
              </div>
            </PullToRefresh>
          </div>
          {windows.map((w) => (
            <MobileApp key={w.id} win={w} visible={!showHome && w.id === focusedId} />
          ))}
          {overlay === "notifications" && (
            <div className="absolute inset-0 z-30 bg-background" data-testid="mobile-notifications">
              <NotificationPanel touch onOpenLink={openLink} />
            </div>
          )}
          {overlay === "more" && (
            <MoreSheet
              apps={apps}
              windows={windows}
              currentId={current?.id ?? null}
              onSelect={selectApp}
              onFocus={(id) => {
                setOverlay("none");
                setReturns([]);
                useWindowStore.getState().focus(id);
                setHome(false);
              }}
              onClose={(id) => useWindowStore.getState().close(id)}
              onNotifications={() => setOverlay("notifications")}
              onLogout={() => void doLogout()}
            />
          )}
        </main>

        <nav
          className="shrink-0 border-t bg-background/90 pr-safe pb-safe pl-safe backdrop-blur-md"
          aria-label="하단 내비게이션"
          data-testid="mobile-nav"
        >
          <ul className="flex h-14 items-stretch">
            {navItems.map((id) => {
              const m = webModuleMap.get(id)?.manifest;
              const label = id === MOBILE_HOME_ID ? "홈" : (m?.name ?? id);
              const active = activeNav === id;
              return (
                <li key={id} className="flex-1">
                  <button
                    type="button"
                    className={cn(
                      "flex h-full w-full flex-col items-center justify-center gap-0.5 text-[11px]",
                      active ? "font-semibold text-primary" : "text-muted-foreground",
                    )}
                    aria-current={active ? "page" : undefined}
                    data-testid="mobile-nav-item"
                    data-id={id}
                    onClick={() => selectApp(id)}
                  >
                    {id === MOBILE_HOME_ID ? (
                      <HomeIcon className="size-5" />
                    ) : (
                      <span className="text-lg leading-5">{m?.icon}</span>
                    )}
                    <span className="max-w-full truncate px-1">{label}</span>
                  </button>
                </li>
              );
            })}
            <li className="flex-1">
              <button
                type="button"
                className={cn(
                  "flex h-full w-full flex-col items-center justify-center gap-0.5 text-[11px]",
                  activeNav === "more" ? "font-semibold text-primary" : "text-muted-foreground",
                )}
                aria-current={activeNav === "more" ? "page" : undefined}
                data-testid="mobile-nav-item"
                data-id="more"
                onClick={() => setOverlay(overlay === "more" ? "none" : "more")}
              >
                <EllipsisIcon className="size-5" />
                <span>더보기</span>
              </button>
            </li>
          </ul>
        </nav>
        <ReauthDialog />
        <LazySpotlight onLogout={() => void doLogout()} />
        <Toaster
          theme={theme}
          position="top-center"
          richColors={false}
          offset={{ top: "calc(env(safe-area-inset-top) + 56px)" }}
          mobileOffset={{ top: "calc(env(safe-area-inset-top) + 56px)" }}
        />
      </div>
    </HostContext.Provider>
  );
}
