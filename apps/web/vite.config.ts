import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { bundleReport } from "./build/bundle-report.ts";
import { precompress } from "./build/precompress.ts";
import { swPrecache } from "./build/sw-precache.ts";

const gatewayUrl = process.env["GATEWAY_URL"] ?? "http://localhost:8080";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    bundleReport({ initialGzipBudgetKb: 160 }),
    swPrecache({
      shellModules: [
        "src/auth/LoginPage.tsx",
        "src/shell/Desktop.tsx",
        // 13단계: 폰에서 오프라인으로 열 때와 공유 받기 화면
        "src/shell/mobile/MobileShell.tsx",
        "src/share/route.tsx",
      ],
      staticFiles: ["favicon.svg", "manifest.webmanifest", "icons/icon-192.png"],
    }),
    precompress(),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@rjsf/validator-ajv8": fileURLToPath(new URL("./src/lib/rjsf-ajv-stub.ts", import.meta.url)),
    },
    // 워크스페이스 패키지(modules/*, packages/ui)가 같은 React 인스턴스를 쓰게 한다
    dedupe: ["react", "react-dom"],
  },
  server: {
    port: 5173,
    proxy: {
      // SSE(/api/notifications/stream)도 같은 프록시를 쓴다
      "/api": { target: gatewayUrl, changeOrigin: false },
      "/dav": { target: gatewayUrl, changeOrigin: false },
      // 11단계: 공개 공유 경로 (`/src/...` 같은 개발 모듈 경로와 겹치지 않게 정규식으로)
      "^/s/": { target: gatewayUrl, changeOrigin: false },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
