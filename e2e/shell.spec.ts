import { expect, test } from "@playwright/test";

test("빈 셸이 열리고 서버 상태가 정상이다", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("desktop")).toBeVisible();
  await expect(page.getByTestId("taskbar")).toBeVisible();
  await expect(page.getByTestId("health")).toHaveAttribute("data-status", "ok");

  await page.getByRole("button", { name: "시작" }).click();
  await expect(page.getByRole("dialog", { name: "앱 런처" })).toBeVisible();
});
