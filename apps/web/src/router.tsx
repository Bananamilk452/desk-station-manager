import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { z } from "zod";
import { meQuery, statusQuery } from "./api/queries.ts";
import { shareSearchSchema } from "./share/search.ts";
import { RouteError } from "./shell/RouteError.tsx";

// 라우팅 (T1.14): 설치 전에는 마법사만, 로그인 전에는 로그인 화면만 열린다.
// 화면 코드는 경로마다 따로 로드한다 (T9.2): 로그인 화면이 바탕화면/스포트라이트 코드를 받지 않는다.
// lazyRouteComponent는 beforeLoad 다음 로드 단계에서 청크를 미리 받아 두므로 Suspense 깜빡임이 없다.

interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });

/** 유지보수 모드(전체 복원 중, T14.8)면 어느 화면이든 안내 화면으로 보낸다 */
async function guardMaintenance(queryClient: QueryClient) {
  const status = await queryClient.fetchQuery(statusQuery);
  if (status.maintenance !== null) throw redirect({ to: "/maintenance" });
  return status;
}

const maintenanceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/maintenance",
  component: lazyRouteComponent(
    () => import("./maintenance/MaintenancePage.tsx"),
    "MaintenancePage",
  ),
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async ({ context }) => {
    const status = await guardMaintenance(context.queryClient);
    if (status.installed) throw redirect({ to: "/login" });
  },
  component: lazyRouteComponent(() => import("./setup/SetupWizard.tsx"), "SetupWizard"),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: z.object({ redirect: z.string().max(512).optional() }),
  beforeLoad: async ({ context }) => {
    const status = await guardMaintenance(context.queryClient);
    if (!status.installed) throw redirect({ to: "/setup" });
    const me = await context.queryClient.fetchQuery(meQuery);
    if (me !== null) throw redirect({ to: "/" });
  },
  component: lazyRouteComponent(() => import("./auth/LoginPage.tsx"), "LoginRoute"),
});

/** OAuth 리디렉션 도착 (T3.3). 셸 밖에서 열리고, 세션은 API 요청에서 확인한다 */
const oauthCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/oauth/callback",
  component: lazyRouteComponent(() => import("./auth/OAuthCallback.tsx"), "OAuthCallback"),
});

/**
 * PWA 공유 타깃 (T13.9, T13.10): Service Worker가 보관한 공유 내용의 저장 위치를 고른다. 셸 밖 화면이다.
 * 로그인이 안 되어 있으면 로그인한 뒤 같은 주소로 돌아온다(보관 내용은 IndexedDB에 그대로 있다).
 */
const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/share",
  validateSearch: (s: Record<string, unknown>) => {
    const r = shareSearchSchema.safeParse(s);
    return r.success ? r.data : {};
  },
  beforeLoad: async ({ context, location }) => {
    const status = await guardMaintenance(context.queryClient);
    if (!status.installed) throw redirect({ to: "/setup" });
    const me = await context.queryClient.fetchQuery(meQuery);
    if (me === null) throw redirect({ to: "/login", search: { redirect: location.href } });
  },
  component: lazyRouteComponent(() => import("./share/route.tsx"), "ShareScreen"),
});

/** 바탕화면 레이아웃: 하위 경로(/, /app/$appId)가 바뀌어도 셸은 다시 마운트되지 않는다 */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "shell",
  beforeLoad: async ({ context, location }) => {
    const status = await guardMaintenance(context.queryClient);
    if (!status.installed) throw redirect({ to: "/setup" });
    const me = await context.queryClient.fetchQuery(meQuery);
    if (me === null) {
      throw redirect({
        to: "/login",
        search: location.pathname === "/" ? {} : { redirect: location.href },
      });
    }
  },
  component: lazyRouteComponent(() => import("./shell/Desktop.tsx"), "ShellRoute"),
});

const desktopRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  component: () => null,
});
/** 알림 딥링크: /app/<appId>?params → 해당 앱 창을 연다 */
const appRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/app/$appId",
  component: () => null,
});

const routeTree = rootRoute.addChildren([
  maintenanceRoute,
  setupRoute,
  loginRoute,
  oauthCallbackRoute,
  shareRoute,
  shellRoute.addChildren([desktopRoute, appRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: false,
    defaultErrorComponent: RouteError,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
