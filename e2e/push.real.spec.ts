import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";

// 실제 Web Push 수신 확인 (1단계 완료 기준 "테스트 푸시를 받는다").
// Playwright 번들 Chromium과 시크릿 컨텍스트는 Push 서비스(FCM)에 구독할 수 없으므로(ADR 011),
// 설치된 Chrome + 영구 프로필로 실행한다. 로컬 수동 확인용: E2E_REAL_PUSH=1 pnpm test:e2e e2e/push.real.spec.ts

const PASSWORD = process.env["E2E_PASSWORD"] ?? "sakura blossom spring 2026";
const BASE = process.env["E2E_BASE_URL"] ?? "http://localhost:8080";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";

test.skip(
  process.env["E2E_REAL_PUSH"] !== "1",
  "E2E_REAL_PUSH=1일 때만 실행 (설치된 Chrome과 인터넷 필요)",
);

test("설치된 Chrome에서 Push 구독 → 테스트 Push → Service Worker가 OS 알림을 띄운다", async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), "desk-push-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: false,
    viewport: { width: 1440, height: 900 },
    permissions: ["notifications"],
    baseURL: BASE,
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("/login");
    await page.getByLabel("패스워드").fill(PASSWORD);
    await page.getByRole("button", { name: "패스워드로 로그인" }).click();
    await expect(page.getByTestId("desktop")).toBeVisible();

    await page.getByRole("button", { name: "시작", exact: true }).click();
    await page
      .getByRole("dialog", { name: "앱 런처" })
      .getByRole("button", { name: "설정" })
      .click();
    const settings = page.locator('[data-testid=window][data-app="settings"]');
    await settings.getByRole("button", { name: "최대화" }).click();
    await settings.getByRole("button", { name: "알림" }).click();

    await settings.getByRole("button", { name: "이 기기에서 Push 받기" }).click();
    await expect(settings.getByText("Push 구독 중")).toBeVisible({ timeout: 30_000 });
    await expect(settings).toContainText("fcm.googleapis.com");

    await settings.getByTestId("test-push").click();
    const shown = settings.getByTestId("shown-notifications");
    await expect(shown).toContainText("테스트 알림", { timeout: 30_000 });
    await expect(shown).toContainText("채널: push");
    if (SHOTS) await page.screenshot({ path: "docs/screenshots/phase-1/18-real-web-push.png" });
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
