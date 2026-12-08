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
  projects: [
    // 단계별 spec (phase1이 설치하고 나머지가 이어 쓴다)
    {
      name: "chromium",
      testIgnore: ["core/**", "recovery/**", /phase1\d\.spec\.ts$/],
      use: { ...devices["Desktop Chrome"] },
    },
    // 10단계 이후 spec. 파일 이름순으로는 phase10이 phase2보다 앞이라, 1~9단계가 끝난 뒤에 돌도록 프로젝트를 나눈다
    {
      name: "chromium-late",
      testMatch: /phase1\d\.spec\.ts$/,
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"] },
    },
    // 핵심 흐름 (T9.6): 새로 설치한 인스턴스 하나로 따로 돈다. `pnpm test:e2e:core`
    { name: "core", testDir: "./e2e/core", use: { ...devices["Desktop Chrome"] } },
    // 복구 테스트 (T14.16): scripts/recovery-test.sh가 RECOVERY_STEP을 바꿔 가며 두 번 부른다
    { name: "recovery", testDir: "./e2e/recovery", use: { ...devices["Desktop Chrome"] } },
  ],
});
