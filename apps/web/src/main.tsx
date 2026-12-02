import "./zod-config.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerServiceWorker } from "./lib/push.ts";
import { applyTheme, readStoredTheme, watchSystemTheme } from "./lib/theme.ts";
import { createAppRouter } from "./router.tsx";
import "./styles.css";

applyTheme(readStoredTheme());
watchSystemTheme();
void registerServiceWorker();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});
const router = createAppRouter(queryClient);

const rootEl = document.getElementById("root");
if (rootEl === null) throw new Error("#root not found");

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
