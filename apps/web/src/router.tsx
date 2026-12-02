import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import { Desktop } from "./shell/Desktop.tsx";

const rootRoute = createRootRoute({ component: Outlet });

const desktopRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: Desktop,
});

export const router = createRouter({ routeTree: rootRoute.addChildren([desktopRoute]) });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
