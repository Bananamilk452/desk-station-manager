import { expect, test, type Page } from "@playwright/test";

// 1단계 완료 기준 (TASK): 마법사를 마친 뒤 로그인하고, 더미 모듈 창 2개를 띄우고, 테스트 알림을 받는다.
// 새로 설치된 인스턴스가 필요하다 (DESK_SETUP_TOKEN=E2E_SETUP_TOKEN으로 띄운 gateway).
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-1/에 화면을 남긴다.

const TOKEN = process.env["E2E_SETUP_TOKEN"] ?? "e2e-setup-token-0123456789abcdef";
const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";

test.describe.configure({ mode: "serial" });

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `docs/screenshots/phase-1/${name}.png` });
}

/** CDP 가상 인증기: 실제 지문/보안키 없이 패스키 등록/로그인을 검증한다 */
async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

test.use({ viewport: { width: 1440, height: 900 } });

let recoveryCode = "";

test("설치 마법사: 토큰 → 기본 정보 → 패스워드 → 패스키 → 복구 코드 → 완료", async ({ page }) => {
  await addVirtualAuthenticator(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByText("설치를 시작합니다")).toBeVisible();
  await shot(page, "01-setup-token");

  await page.getByLabel("설정 토큰").fill("wrong-token");
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("alert")).toContainText("올바르지 않습니다");
  await page.getByLabel("설정 토큰").fill(TOKEN);
  await page.getByRole("button", { name: "다음" }).click();
  // 14단계: backup 서비스가 있으면 "새로 설치 / 백업에서 복원"을 먼저 고른다
  await page.getByTestId("setup-new").click();

  await expect(page.getByTestId("https-check")).toContainText("보안 컨텍스트");
  await shot(page, "02-setup-basics");
  await page.getByRole("button", { name: "저장하고 다음" }).click();

  await page.getByLabel("패스워드", { exact: true }).fill("too short");
  await expect(page.getByRole("button", { name: "패스워드 저장" })).toBeDisabled();
  await page.getByLabel("패스워드", { exact: true }).fill(PASSWORD);
  await page.getByLabel("패스워드 확인").fill(PASSWORD);
  await shot(page, "03-setup-password");
  await page.getByRole("button", { name: "패스워드 저장" }).click();

  await expect(page.getByLabel("패스키 이름")).toBeVisible();
  await page.getByLabel("패스키 이름").fill("E2E 가상 인증기");
  await shot(page, "04-setup-passkey");
  // 가상 인증기로 등록하면 바로 복구 코드 단계로 넘어간다
  await page.getByRole("button", { name: "패스키 등록" }).click();

  const codes = page.getByTestId("recovery-codes");
  await expect(codes).toContainText(/[A-Z2-9]{5}-[A-Z2-9]{5}/);
  recoveryCode = ((await codes.innerText()).split("\n")[0] ?? "").trim();
  await shot(page, "05-setup-recovery-codes");
  await page.getByRole("checkbox", { name: "복구 코드를 안전한 곳에 저장했습니다" }).check();
  await page.getByRole("button", { name: "다음" }).click();

  await expect(page.getByText("마스터 키를 백업하세요")).toBeVisible();
  await expect(page.getByText("SMB(445 포트)를 인터넷에 열지 마세요")).toBeVisible();
  await page.getByRole("checkbox", { name: "위 내용을 확인했습니다" }).check();
  await shot(page, "06-setup-confirm");
  await page.getByRole("button", { name: "설치 완료" }).click();
  await expect(page.getByText("설치 완료 🌸")).toBeVisible();
  await shot(page, "07-setup-optional");

  // 설치 후 설정 API는 잠긴다
  const locked = await page.request.post("/api/setup/token", {
    data: { token: TOKEN },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(locked.status()).toBe(410);
});

test("로그인: 패스워드, 패스키, 복구 코드", async ({ page }) => {
  await addVirtualAuthenticator(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("button", { name: "패스키로 로그인" })).toBeVisible();
  await shot(page, "10-login");

  await page.getByLabel("패스워드").fill("wrong password!!");
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByRole("alert")).toContainText("올바르지 않습니다");

  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
  await expect(page.getByTestId("health")).toHaveAttribute("data-status", "ok");

  // 로그아웃 후 복구 코드로 로그인
  await page.getByRole("button", { name: "시작" }).click();
  await page.getByRole("button", { name: "로그아웃" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.getByRole("button", { name: /모두 잃어버렸나요/ }).click();
  await page.getByLabel("복구 코드").fill(recoveryCode);
  await page.getByRole("button", { name: "복구 코드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
}

async function openFromLauncher(page: Page, name: string) {
  await page.getByRole("button", { name: "시작" }).click();
  await page
    .getByRole("dialog", { name: "앱 런처" })
    // 버튼 이름은 "아이콘 앱이름". "설정"이 "LLM 설정"에 걸리지 않게 앱 이름 전체를 맞춘다
    .getByRole("button", {
      name: new RegExp(`^\\S+\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    })
    .click();
}

test("셸: 더미 모듈 창 2개, singleton, 드래그 스냅, 최소화/복원, 레이아웃 복원", async ({
  page,
}) => {
  await login(page);
  await openFromLauncher(page, "시계 (데모)");
  await expect(page.getByTestId("clock-time")).toHaveText(/^\d{2}:\d{2}:\d{2}$/);
  await openFromLauncher(page, "메모장 (데모)");
  await openFromLauncher(page, "메모장 (데모)");
  const windows = page.getByTestId("window");
  await expect(windows).toHaveCount(3);
  // singleton: 시계는 다시 열어도 하나
  await openFromLauncher(page, "시계 (데모)");
  await expect(page.locator('[data-testid=window][data-app="demo-clock"]')).toHaveCount(1);

  const notepads = page.locator('[data-testid=window][data-app="demo-notepad"]');
  await notepads.first().getByLabel("메모 내용").fill("벚꽃 구경 계획\n- 토요일 오전\n- 도시락");
  await expect(page.getByTestId("taskbar")).toContainText("벚꽃 구경 계획");

  // 제목 표시줄을 화면 왼쪽 끝으로 끌면 왼쪽 반으로 스냅
  const desktop = (await page.getByTestId("desktop").boundingBox()) ?? {
    x: 0,
    y: 0,
    width: 1440,
    height: 850,
  };
  const dragTo = async (title: ReturnType<Page["locator"]>, x: number, y: number) => {
    const box = await title.boundingBox();
    if (box === null) throw new Error("no titlebar");
    await page.mouse.move(box.x + 60, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 12 });
    await page.mouse.up();
  };
  // 겹친 창 뒤에 있을 수 있으므로 작업표시줄에서 먼저 앞으로 가져온다 (순서: 시계, 메모장1, 메모장2)
  const taskbarItems = page.getByTestId("taskbar-item");
  await taskbarItems.nth(1).click();
  await dragTo(notepads.first().getByTestId("window-titlebar"), desktop.x + 2, desktop.y + 300);
  await expect(notepads.first()).toHaveCSS("left", "0px");
  await expect(notepads.first()).toHaveCSS("width", `${Math.round(desktop.width / 2)}px`);

  const clock = page.locator('[data-testid=window][data-app="demo-clock"]');
  await taskbarItems.nth(0).click();
  await dragTo(
    clock.getByTestId("window-titlebar"),
    desktop.x + desktop.width - 2,
    desktop.y + 300,
  );
  await expect(clock).toHaveCSS("left", `${Math.round(desktop.width / 2)}px`);

  // 두 번째 메모장은 가운데 쪽으로 옮긴다
  await taskbarItems.nth(2).click();
  await dragTo(
    notepads.nth(1).getByTestId("window-titlebar"),
    desktop.x + desktop.width / 2 - 120,
    desktop.y + 420,
  );
  await shot(page, "09-desktop-windows");

  // 최소화 → 작업표시줄로 복원
  await notepads.nth(1).getByRole("button", { name: "최소화" }).click();
  await expect(notepads.nth(1)).toBeHidden();
  await taskbarItems.nth(2).click();
  await expect(notepads.nth(1)).toBeVisible();

  // 레이아웃 복원 (device 설정): 새로고침해도 창 3개가 그대로
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.getByTestId("window")).toHaveCount(3);
  await expect(page.locator('[data-testid=window][data-app="demo-clock"]')).toHaveCSS(
    "left",
    `${Math.round(desktop.width / 2)}px`,
  );
});

test("알림: 테스트 알림 토스트 + 알림 센터, 모듈 알림, 딥링크", async ({ page }) => {
  await login(page);
  await openFromLauncher(page, "설정");
  const settings = page.locator('[data-testid=window][data-app="settings"]');
  await settings.getByRole("button", { name: "알림" }).click();
  await expect(settings.getByTestId("push-checks")).toContainText("보안 컨텍스트");
  await settings.getByTestId("test-toast").click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "테스트 알림" });
  await expect(toast).toBeVisible();
  await shot(page, "11-notification-toast");

  // 모듈(시계)이 보낸 알림
  await openFromLauncher(page, "시계 (데모)");
  await page.getByRole("button", { name: "알람 알림 보내기" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "알람" })).toBeVisible();

  await page.getByTestId("notification-bell").click();
  const center = page.getByRole("dialog", { name: "알림 센터" });
  await expect(center).toContainText("테스트 알림");
  await expect(center).toContainText("⏰ 알람");
  await shot(page, "12-notification-center");
  await center.getByRole("button", { name: "모두 읽음" }).click();
  await expect(page.getByTestId("notification-bell")).toHaveAccessibleName(
    "알림 센터 (읽지 않음 0)",
  );
  await page.keyboard.press("Escape");

  // 딥링크: /app/settings?tab=audit
  await page.goto("/app/settings?tab=audit");
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page
      .locator('[data-testid=window][data-app="settings"]')
      .getByText("감사 로그", { exact: true })
      .first(),
  ).toBeVisible();
  await expect(page.locator('[data-testid=window][data-app="settings"]')).toContainText(
    "auth.login",
  );
  await shot(page, "13-settings-audit");
});

test("설정: 모듈 설정 폼, 보안(재인증), 기기 목록, 테마", async ({ page }) => {
  await addVirtualAuthenticator(page);
  await login(page);
  await openFromLauncher(page, "설정");
  const settings = page.locator('[data-testid=window][data-app="settings"]');
  await settings.getByRole("button", { name: "최대화" }).click();

  await settings.getByRole("button", { name: "앱 설정" }).click();
  const clockCard = settings.getByTestId("module-settings-demo-clock");
  await expect(clockCard).toBeVisible();
  await clockCard.getByLabel("알람 알림 문구", { exact: true }).fill("벚꽃이 피었습니다");
  await clockCard.getByRole("button", { name: "저장" }).click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "설정을 저장했습니다" }),
  ).toBeVisible();
  await shot(page, "14-settings-modules");

  await settings.getByRole("button", { name: "기기" }).click();
  await expect(settings.getByText("현재 기기")).toBeVisible();
  await shot(page, "15-settings-sessions");

  await settings.getByRole("button", { name: "보안" }).click();
  await expect(settings.getByText("현재 RP ID")).toBeVisible();
  await shot(page, "16-settings-security");

  await settings.getByRole("button", { name: "일반" }).click();
  await settings.getByRole("button", { name: "다크" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await settings.getByRole("button", { name: "이전 크기로" }).click();
  await openFromLauncher(page, "메모장 (데모)");
  await page.getByLabel("메모 내용").last().fill("밤 벚꽃 🌸");
  await expect(page.getByRole("dialog", { name: "앱 런처" })).toBeHidden();
  await shot(page, "17-dark-theme");
  await page.getByTestId("taskbar-item").first().click();
  await settings.getByRole("button", { name: "라이트" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});
