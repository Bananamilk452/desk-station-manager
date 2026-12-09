import { expect, test, type Locator, type Page } from "@playwright/test";

// 핵심 흐름 E2E (T9.6, 9단계 완료 기준): 마법사 → 로그인 → PWA 설치 가능/오프라인 셸 → 창 열기 → 파일 업로드 → 에이전트 승인.
// 단계별 spec(e2e/phase*.spec.ts)과 달리 이 묶음만으로 배포가 쓸 만한지 확인하는 짧은 회귀 테스트다.
// **새로 설치한 인스턴스**가 필요하다 (DESK_SETUP_TOKEN=E2E_SETUP_TOKEN, compose.e2e.yaml의 가짜 LLM).
//   pnpm test:e2e:core
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-9/에 화면을 남긴다.

const TOKEN = process.env["E2E_SETUP_TOKEN"] ?? "e2e-setup-token-0123456789abcdef";
const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({ viewport: { width: 1440, height: 900 }, locale: "ko-KR", timezoneId: "Asia/Seoul" });

let page: Page;

async function shot(name: string) {
  if (!SHOTS) return;
  // 패널/토스트 애니메이션이 끝난 뒤 찍는다
  await page.waitForTimeout(400);
  await page.screenshot({ path: `docs/screenshots/phase-9/${name}.png` });
}

const origin = () => ({ origin: new URL(page.url()).origin });
const win = (app: string): Locator => page.locator(`[data-testid=window][data-app="${app}"]`);

async function openFromLauncher(name: string) {
  await page.getByRole("button", { name: "시작", exact: true }).click();
  await page
    .getByRole("dialog", { name: "앱 런처" })
    .getByRole("button", { name: new RegExp(`^\\S+\\s+${name}$`) })
    .click();
}

async function api<T>(method: "GET" | "POST" | "PUT", path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(path, {
    method,
    headers: origin(),
    ...(data === undefined ? {} : { data }),
  });
  expect(res.ok(), `${method} ${path} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  // CDP 가상 인증기: 실제 보안키 없이 마법사의 패스키 단계를 지난다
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
});

test.afterAll(async () => {
  await page.close();
});

test("설치 마법사", async () => {
  // 같은 인스턴스에서 다시 돌릴 때는 건너뛴다 (나머지 흐름은 같은 패스워드로 이어진다)
  const status = (await (await page.request.get("/api/system/status")).json()) as {
    installed: boolean;
  };
  test.skip(status.installed && process.env["CI"] === undefined, "이미 설치된 인스턴스");
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("설정 토큰").fill(TOKEN);
  await page.getByRole("button", { name: "다음" }).click();
  // 14단계: backup 서비스가 있으면 "새로 설치 / 백업에서 복원"을 먼저 고른다
  await page.getByTestId("setup-new").click();
  await page.getByRole("button", { name: "저장하고 다음" }).click();
  await page.getByLabel("패스워드", { exact: true }).fill(PASSWORD);
  await page.getByLabel("패스워드 확인").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드 저장" }).click();
  await page.getByLabel("패스키 이름").fill("E2E 가상 인증기");
  await page.getByRole("button", { name: "패스키 등록" }).click();
  await expect(page.getByTestId("recovery-codes")).toContainText(/[A-Z2-9]{5}-[A-Z2-9]{5}/);
  await page.getByRole("checkbox", { name: "복구 코드를 안전한 곳에 저장했습니다" }).check();
  await page.getByRole("button", { name: "다음" }).click();
  await page.getByRole("checkbox", { name: "위 내용을 확인했습니다" }).check();
  await page.getByRole("button", { name: "설치 완료" }).click();
  await expect(page.getByText("설치 완료 🌸")).toBeVisible();
});

test("로그인", async () => {
  // 마법사가 끝나면 이미 로그인된 상태라 세션을 지우고 다시 들어온다
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
  await expect(page.getByTestId("health")).toHaveAttribute("data-status", "ok");
});

test("PWA: 매니페스트와 Service Worker로 설치 가능, 앱 셸 캐시, 오프라인에서도 열린다 (T9.1)", async () => {
  // 매니페스트: 이름, standalone, 192/512 아이콘, maskable
  const manifestRes = await page.request.get("/manifest.webmanifest");
  expect(manifestRes.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = (await manifestRes.json()) as {
    name: string;
    display: string;
    start_url: string;
    icons: Array<{ sizes: string; purpose?: string }>;
  };
  expect(manifest).toMatchObject({ name: "Desk Station", display: "standalone", start_url: "/" });
  expect(manifest.icons.map((i) => i.sizes)).toEqual(
    expect.arrayContaining(["192x192", "512x512"]),
  );
  expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);

  // Service Worker가 페이지를 제어하고, 이번 빌드의 셸을 캐시했다
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), {
      timeout: 15_000,
    })
    .toBe(true);
  const cached = await page.evaluate(async () => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("desk-shell-"));
    const cache = keys[0] === undefined ? null : await caches.open(keys[0]);
    const urls = cache === null ? [] : (await cache.keys()).map((r) => new URL(r.url).pathname);
    return { keys, urls };
  });
  expect(cached.keys).toHaveLength(1);
  expect(cached.urls).toContain("/index.html");
  expect(cached.urls.some((u) => /^\/assets\/Desktop-.+\.js$/.test(u))).toBe(true);

  // Chromium이 판단한 설치 가능 여부 (Lighthouse/주소창 설치 아이콘과 같은 검사)
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = (await cdp.send("Page.getInstallabilityErrors")) as {
    installabilityErrors: Array<{ errorId: string }>;
  };
  expect(installabilityErrors.map((e) => e.errorId)).toEqual([]);
  await cdp.detach();

  // 정적 파일: 해시 자산은 immutable + 미리 압축, sw.js는 매번 확인
  const asset = cached.urls.find((u) => u.startsWith("/assets/") && u.endsWith(".js")) ?? "";
  const assetRes = await page.request.get(asset, { headers: { "accept-encoding": "br" } });
  expect(assetRes.headers()["cache-control"]).toContain("immutable");
  expect(assetRes.headers()["content-encoding"]).toBe("br");
  expect((await page.request.get("/sw.js")).headers()["cache-control"]).toBe("no-cache");

  // 설정 > 일반: 설치 안내 카드
  await page.goto("/app/settings?tab=general");
  const card = win("settings").getByTestId("pwa-install");
  await expect(card.getByTestId("pwa-checks")).toContainText("오프라인 앱 셸 준비됨");
  await shot("01-pwa-install-card");

  // 오프라인: 캐시한 셸이 열리고 오프라인 화면을 보여 준다. 연결되면 스스로 바탕화면으로 돌아온다
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByTestId("offline-screen")).toBeVisible();
  await expect(page.getByRole("heading", { name: "오프라인입니다" })).toBeVisible();
  await shot("02-offline-shell");
  await page.context().setOffline(false);
  // online 이벤트로 다시 시도한다. 네트워크 에뮬레이션이 Service Worker에 늦게 풀리면 "다시 시도" 버튼으로 한 번 더
  await expect(async () => {
    const retry = page.getByRole("button", { name: "다시 시도" });
    if (await retry.isVisible()) await retry.click();
    await expect(page.getByTestId("desktop")).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
});

test("창 열기: 런처로 앱 창 두 개, 작업표시줄", async () => {
  await page.goto("/");
  await openFromLauncher("파일");
  await expect(win("files")).toBeVisible();
  await openFromLauncher("메모");
  await expect(win("notes")).toBeVisible();
  await expect(page.getByTestId("taskbar-item")).toHaveCount(
    await page.getByTestId("window").count(),
  );
});

test("파일 업로드: 파일 앱에서 올리면 목록과 작업 패널에 보인다", async () => {
  await page.getByTestId("taskbar-item").filter({ hasText: "파일" }).click();
  const files = win("files");
  // 다시 돌려도 이름이 겹치지 않게 한다
  const uploadName = `핵심 흐름 ${Date.now()}.txt`;
  await files.getByTestId("upload-input").setInputFiles({
    name: uploadName,
    mimeType: "text/plain",
    buffer: Buffer.from("핵심 흐름 업로드\n".repeat(500)),
  });
  await expect(files.getByTestId("file-row").filter({ hasText: uploadName })).toBeVisible();
  await files.getByTestId("tasks-button").click();
  await expect(page.getByTestId("task-panel").getByTestId("task-row").first()).toHaveAttribute(
    "data-state",
    "done",
  );
  await shot("03-core-windows-upload");
  await page.keyboard.press("Escape");
  const listing = await api<{ entries: Array<{ name: string }> }>(
    "GET",
    "/api/modules/files/list?path=%2F",
  );
  expect(listing.entries.map((i) => i.name)).toContain(uploadName);
});

test("에이전트 승인: 쓰기 도구는 승인 카드를 거친 뒤에만 실행된다", async () => {
  // 다시 돌릴 때를 위해 지난번에 만든 메모를 지운다
  const notePath = `/api/modules/notes/note?path=${encodeURIComponent("에이전트/할 일.md")}`;
  await page.request.post("/api/modules/files/delete", {
    headers: origin(),
    data: { paths: ["/Notes/에이전트/할 일.md"] },
  });
  // 가짜 OpenAI 호환 LLM(e2e/mock-llm)을 API로 연결한다
  // provider 등록은 최근 본인 확인이 필요하다
  await api("POST", "/api/auth/reauth/password", { password: PASSWORD });
  const created = await page.request.post("/api/llm/providers", {
    headers: origin(),
    data: {
      providerId: "openai-compatible",
      label: "로컬 LLM",
      values: { baseURL: "http://mock-llm:9100/v1", apiKey: "mock-key-0123456789" },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: providerId } = (await created.json()) as { id: string };
  await api("POST", `/api/llm/providers/${providerId}/models`, {
    models: [{ modelId: "mock-agent" }],
  });
  const ov = await api<{
    providers: Array<{ id: string; models: Array<{ id: string; modelId: string }> }>;
  }>("GET", "/api/llm");
  const modelId = ov.providers.find((p) => p.id === providerId)?.models[0]?.id ?? "";
  await api("PUT", "/api/llm/settings", {
    defaults: { agent: modelId, fast: modelId, summary: modelId, memory: modelId },
    monthlyBudget: null,
    blockOnBudget: false,
  });

  await page.goto("/app/agent");
  const w = win("agent");
  await w.getByRole("button", { name: "새 대화" }).click();
  await w.getByLabel("에이전트에게 요청").fill("할 일 메모 만들어 줘");
  await w.getByRole("button", { name: "시작" }).click();
  const chat = w.getByTestId("agent-chat");
  await expect(chat).toHaveAttribute("data-status", "waiting_approval", { timeout: 60_000 });
  const card = chat.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await expect(card).toContainText("메모 만들기");
  expect((await page.request.get(notePath)).status()).toBe(404);
  await shot("04-core-agent-approval");

  await card.getByRole("button", { name: /^승인/ }).click();
  await expect(chat).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
  await expect(card).toHaveAttribute("data-status", "executed");
  expect((await page.request.get(notePath)).ok()).toBe(true);
});
