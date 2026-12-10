import "./zod-config.ts";
import { ApiRequestError } from "@desk/module-sdk/web";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { InsecureContextPage } from "./insecure/InsecureContextPage.tsx";
import { initPwa } from "./lib/pwa.ts";
import { applyTheme, readStoredTheme, watchSystemTheme } from "./lib/theme.ts";
import { createAppRouter } from "./router.tsx";
import "./styles.css";

applyTheme(readStoredTheme());
watchSystemTheme();
initPwa();

// 전체 복원이 시작되면(유지보수 모드, T14.8) 열려 있던 다른 탭도 API가 503 MAINTENANCE를 받는다: 안내 화면으로 보낸다
const onApiError = (err: unknown) => {
  if (
    err instanceof ApiRequestError &&
    err.code === "MAINTENANCE" &&
    window.location.pathname !== "/maintenance"
  )
    window.location.assign("/maintenance");
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  queryCache: new QueryCache({ onError: onApiError }),
  mutationCache: new MutationCache({ onError: onApiError }),
});
const router = createAppRouter(queryClient);

const rootEl = document.getElementById("root");
if (rootEl === null) throw new Error("#root not found");

createRoot(rootEl).render(
  <StrictMode>
    {window.isSecureContext ? (
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    ) : (
      <InsecureContextPage />
    )}
  </StrictMode>,
);
