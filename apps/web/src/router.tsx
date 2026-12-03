import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useLocation,
  useSearch,
} from "@tanstack/react-router";
import { z } from "zod";
import { meQuery, statusQuery } from "./api/queries.ts";
import { LoginPage } from "./auth/LoginPage.tsx";
import { OAuthCallback } from "./auth/OAuthCallback.tsx";
import { SetupWizard } from "./setup/SetupWizard.tsx";
import { Desktop } from "./shell/Desktop.tsx";

// 라우팅 (T1.14): 설치 전에는 마법사만, 로그인 전에는 로그인 화면만 열린다.

interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.fetchQuery(statusQuery);
    if (status.installed) throw redirect({ to: "/login" });
  },
  component: SetupWizard,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: z.object({ redirect: z.string().max(512).optional() }),
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.fetchQuery(statusQuery);
    if (!status.installed) throw redirect({ to: "/setup" });
    const me = await context.queryClient.fetchQuery(meQuery);
    if (me !== null) throw redirect({ to: "/" });
  },
  component: function Login() {
    const search = useSearch({ from: "/login" });
    return <LoginPage redirect={search.redirect} />;
  },
});

/** OAuth 리디렉션 도착 (T3.3). 셸 밖에서 열리고, 세션은 API 요청에서 확인한다 */
const oauthCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/oauth/callback",
  component: OAuthCallback,
});

/** 바탕화면 레이아웃: 하위 경로(/, /app/$appId)가 바뀌어도 셸은 다시 마운트되지 않는다 */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "shell",
  beforeLoad: async ({ context, location }) => {
    const status = await context.queryClient.fetchQuery(statusQuery);
    if (!status.installed) throw redirect({ to: "/setup" });
    const me = await context.queryClient.fetchQuery(meQuery);
    if (me === null) {
      throw redirect({
        to: "/login",
        search: location.pathname === "/" ? {} : { redirect: location.href },
      });
    }
  },
  component: function Shell() {
    const location = useLocation();
    const link = location.pathname.startsWith("/app/") ? location.href : undefined;
    return <Desktop initialLink={link} />;
  },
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
  setupRoute,
  loginRoute,
  oauthCallbackRoute,
  shellRoute.addChildren([desktopRoute, appRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: false });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
