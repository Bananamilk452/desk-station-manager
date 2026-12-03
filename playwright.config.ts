import { defineConfig, devices } from "@playwright/test";

// 핵심 흐름 전용 E2E (SPEC 3절). 실행 중인 인스턴스(예: docker compose up)를 대상으로 한다.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // phase2/3는 phase1이 설치를 끝낸 인스턴스를 전제로 하므로 파일을 순서대로 하나씩 돌린다
  workers: 1,
  forbidOnly: process.env["CI"] !== undefined,
  retries: process.env["CI"] === undefined ? 0 : 1,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env["E2E_BASE_URL"] ?? "http://localhost:8080",
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
