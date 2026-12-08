import { defineConfig } from "vitest/config";

// 워크스페이스 패키지마다 하나의 프로젝트. 패키지에 vitest.config.ts가 있으면 그것을 우선한다.
export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "apps/*",
      "modules/*",
      "services/terminal",
      "services/kdeconnect",
      "services/backup",
      { test: { name: "repo", include: ["scripts/**/*.test.ts"] } },
    ],
    passWithNoTests: true,
  },
});
