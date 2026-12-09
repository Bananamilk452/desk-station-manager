import { expect, test, type Locator, type Page } from "@playwright/test";

// 13단계 완료 기준 (TASK): 폰에서 앱을 전체 화면으로 쓰고 하단 내비게이션으로 전환한다. 안드로이드 "공유"로 링크/텍스트/
// 이미지를 노트, 파일, 할 일, 에이전트에 저장하고, iOS 단축어로 `/api/capture`에 메모를 보낸다.
// 공유 시트는 브라우저 밖이라 같은 multipart POST(`/share-target`)를 페이지에서 보내 Service Worker가 받게 한다.
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-13/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const RUN = Date.now().toString(36).slice(-5);
const PIXEL = {
  viewport: { width: 412, height: 839 },
  deviceScaleFactor: 2.625,
  isMobile: true,
  hasTouch: true,
  userAgent:
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

test.describe.configure({ mode: "serial", timeout: 180_000 });

let page: Page;

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  await p.waitForTimeout(600);
  await p.screenshot({ path: `docs/screenshots/phase-13/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const nav = (p: Page, id: string): Locator =>
  p.locator(`[data-testid=mobile-nav-item][data-id="${id}"]`);
const shell = (p: Page) => p.getByTestId("mobile-shell");

async function api<T>(
  p: Page,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  data?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const res = await p.request.fetch(path, {
    method,
    headers: { ...origin(p), ...headers },
    ...(data === undefined ? {} : { data }),
  });
  expect(res.ok(), `${method} ${path} → ${res.status()} ${await res.text()}`).toBe(true);
  const text = await res.text();
  return (text === "" ? {} : JSON.parse(text)) as T;
}

const deviceId = (p: Page) => p.evaluate(() => localStorage.getItem("desk.deviceId") ?? "");

async function openFromMore(p: Page, appId: string) {
  await nav(p, "more").click();
  await p.locator(`[data-testid=mobile-app-launch][data-app="${appId}"]`).click();
  await expect(p.locator(`[data-testid=mobile-app][data-app="${appId}"]`)).toBeVisible();
}

/** 안드로이드 공유 시트가 보내는 것과 같은 multipart POST를 보낸다 (Service Worker가 받는다) */
async function shareFromPhone(
  p: Page,
  data: {
    title?: string;
    text?: string;
    url?: string;
    file?: { name: string; type: string; body: string };
  },
) {
  await p.evaluate(async (d) => {
    await navigator.serviceWorker.ready;
    const form = document.createElement("form");
    form.method = "POST";
    form.action = "/share-target";
    form.enctype = "multipart/form-data";
    for (const k of ["title", "text", "url"] as const) {
      const v = d[k];
      if (v === undefined) continue;
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = k;
      input.value = v;
      form.append(input);
    }
    if (d.file !== undefined) {
      const input = document.createElement("input");
      input.type = "file";
      input.name = "files";
      const dt = new DataTransfer();
      dt.items.add(new File([d.file.body], d.file.name, { type: d.file.type }));
      input.files = dt.files;
      form.append(input);
    }
    document.body.append(form);
    form.submit();
  }, data);
  await p.waitForURL(/\/share\?received=/);
  await expect(p.getByTestId("share-preview")).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ ...PIXEL, timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await page.goto("/login");
  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(shell(page)).toBeVisible();
  // 이 기기의 셸 설정과 위젯 배치를 처음 상태로
  await api(
    page,
    "PUT",
    "/api/settings/shell",
    { values: {} },
    { "x-desk-device": await deviceId(page) },
  );
  await api(
    page,
    "PUT",
    "/api/settings/dashboard",
    { values: { layout: null } },
    {
      "x-desk-device": await deviceId(page),
    },
  );
  await page.reload();
  await expect(shell(page)).toBeVisible();
  // Service Worker가 이 페이지를 제어하게 한다 (공유 POST를 받으려면 필요)
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => navigator.serviceWorker.controller !== null)))
    await page.reload();
  await expect(shell(page)).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

test("모바일 셸: 좁은 터치 화면이면 자동 선택, 홈은 세로 위젯, 하단 내비게이션 기본 4개 + 더보기 (T13.2, T13.3)", async () => {
  await expect(page.getByTestId("taskbar")).toHaveCount(0);
  await expect(shell(page)).toHaveAttribute("data-view", "home");
  const ids = await page
    .getByTestId("mobile-nav-item")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
  expect(ids).toEqual(["home", "mail", "tasks", "notes", "more"]);
  await expect(page.getByTestId("dashboard")).toHaveAttribute("data-variant", "list");
  await expect(page.locator("[data-testid=widget][data-widget='tasks.today']")).toBeVisible();
  await shot(page, "01-mobile-home");
});

test("메일: 목록 → 읽기, 뒤로 가기(히스토리)로 목록 → 홈 (T13.4, T13.6)", async () => {
  await nav(page, "mail").click();
  const app = page.getByTestId("mail-app");
  await expect(app).toHaveAttribute("data-pane", "list");
  await expect(page.getByTestId("mail-row").first()).toBeVisible();
  await shot(page, "02-mail-list");
  await page.getByTestId("mail-row").first().click();
  await expect(app).toHaveAttribute("data-pane", "detail");
  await shot(page, "03-mail-detail");
  await page.goBack();
  await expect(app).toHaveAttribute("data-pane", "list");
  // 상단 뒤로 버튼도 같은 히스토리를 쓴다
  await page.getByTestId("mobile-back").click();
  await expect(shell(page)).toHaveAttribute("data-view", "home");
});

test("앱 전환: 실행 중 앱 상태 유지, 더보기의 최근 앱/전체 앱, 하단 고정 앱 편집 (T13.3)", async () => {
  await nav(page, "tasks").click();
  await expect(page.getByTestId("tasks-app")).toHaveAttribute("data-pane", "list");
  await page.getByTestId("tasks-nav-button").click();
  await expect(page.getByTestId("tasks-app")).toHaveAttribute("data-pane", "nav");
  await page.getByTestId("tasks-view-upcoming").click();
  await expect(page.getByTestId("tasks-app")).toHaveAttribute("data-pane", "list");
  // 다른 앱에 갔다 와도 할 일 앱은 고른 보기를 그대로 둔다 (마운트 유지)
  await nav(page, "notes").click();
  await expect(page.getByTestId("notes-app")).toHaveAttribute("data-pane", "list");
  await nav(page, "tasks").click();
  await expect(page.getByTestId("tasks-app").getByRole("heading", { name: /예정/ })).toBeVisible();

  await openFromMore(page, "calendar");
  await expect(page.getByTestId("calendar-app")).toHaveAttribute("data-pane", "view");
  await shot(page, "04-calendar-agenda");
  await nav(page, "more").click();
  await expect(page.getByTestId("mobile-recent-item")).toHaveCount(4);
  await page.getByTestId("mobile-edit-pins").click();
  await page.locator("[data-testid=mobile-pin][data-app=notes]").click();
  await page.locator("[data-testid=mobile-pin][data-app=calendar]").click();
  await shot(page, "05-more-pins");
  await page.getByTestId("mobile-edit-pins").click();
  await expect(nav(page, "calendar")).toBeVisible();
  await expect(nav(page, "notes")).toHaveCount(0);
  // 기기별 저장
  await expect
    .poll(async () => {
      const s = await api<{ values: { mobilePinned: string[] } }>(
        page,
        "GET",
        "/api/settings/shell",
        undefined,
        {
          "x-desk-device": await deviceId(page),
        },
      );
      return s.values.mobilePinned;
    })
    .toEqual(["home", "mail", "tasks", "calendar"]);
  await page.getByTestId("mobile-back").click();
  await expect(shell(page)).toHaveAttribute("data-view", "app");
});

test("시트형 다이얼로그와 새로고침 후 고정 앱 유지 (T13.5)", async () => {
  await nav(page, "calendar").click();
  await page.getByTestId("calendar-app").getByRole("button", { name: "새 일정" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  // 화면 아래에 붙은 전체 폭 시트
  expect(box?.width).toBeGreaterThan(400);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(830);
  await shot(page, "06-sheet-dialog");
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(nav(page, "calendar")).toBeVisible();
});

test("안드로이드 공유: 링크+텍스트를 새 메모로, 서버 직접 쓰기 없이 /share에서 고른다 (T13.8~T13.11)", async () => {
  const title = `읽을 기사 ${RUN}`;
  await shareFromPhone(page, {
    title,
    text: "출퇴근길에 읽기",
    url: "https://example.com/article",
  });
  // 고르기 전에는 서버에 아무것도 없다
  const before = await page.request.get(
    `/api/modules/notes/note?path=${encodeURIComponent(`${title}.md`)}`,
    { headers: origin(page) },
  );
  expect(before.status()).toBe(404);
  await page.locator("[data-testid=share-target][data-target='notes.note']").click();
  await expect(page.getByTestId("share-options-notes")).toBeVisible();
  await shot(page, "07-share-pick");
  await page.getByTestId("share-save").click();
  await expect(page.getByTestId("share-done")).toContainText("만들었습니다");
  await shot(page, "08-share-done");
  const note = await api<{ content: string }>(
    page,
    "GET",
    `/api/modules/notes/note?path=${encodeURIComponent(`${title}.md`)}`,
  );
  expect(note.content).toContain("<https://example.com/article>");
  expect(note.content).toContain("출퇴근길에 읽기");
  // 보관 내용은 지워졌다
  await page.goto("/share");
  await expect(page.getByTestId("share-empty")).toBeVisible();
});

test("안드로이드 공유: 사진은 파일 폴더, 텍스트는 할 일. 최근 선택을 기억한다 (T13.10)", async () => {
  await shareFromPhone(page, {
    file: { name: `영수증-${RUN}.png`, type: "image/png", body: "png" },
  });
  // 할 일은 파일을 받지 않으므로 고를 수 없다
  await expect(page.locator("[data-testid=share-target][data-target='tasks.task']")).toBeDisabled();
  await page.locator("[data-testid=share-target][data-target='files.save']").click();
  await page.getByTestId("share-save").click();
  await expect(page.getByTestId("share-done")).toContainText("/Inbox");
  const list = await api<{ entries: Array<{ name: string }> }>(
    page,
    "GET",
    "/api/modules/files/list?path=%2FInbox",
  );
  expect(list.entries.map((e) => e.name)).toContain(`영수증-${RUN}.png`);

  await shareFromPhone(page, { text: `치과 예약 ${RUN}\n다음 주 화요일 전에` });
  await page.locator("[data-testid=share-target][data-target='tasks.task']").click();
  await page.getByTestId("share-save").click();
  await expect(page.getByTestId("share-done")).toContainText(`치과 예약 ${RUN}`);

  await shareFromPhone(page, { text: "또 하나" });
  await expect(
    page.locator("[data-testid=share-target][data-target='tasks.task']"),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "취소" }).first().click();
  await expect(shell(page)).toBeVisible();
});

test("Service Worker 없이 서버에 온 공유는 저장하지 않고 안내한다 (T13.9)", async () => {
  const res = await page.request.post("/share-target", {
    multipart: { text: "x" },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(303);
  expect(res.headers()["location"]).toBe("/share?status=no-sw");
  await page.goto("/share?status=no-sw");
  await expect(page.getByTestId("share-no-sw")).toBeVisible();
});

test("iOS 단축어: capture 토큰 발급(재인증, 1회 표시) → /api/capture로 받은 메모에 덧붙인다 (T13.12~T13.14)", async () => {
  await page.goto("/app/settings?tab=capture");
  await expect(page.getByTestId("settings-app")).toHaveAttribute("data-pane", "section");
  await expect(page.getByTestId("shortcut-guide")).toBeVisible();
  await page.getByLabel("이름").fill(`아이폰 ${RUN}`);
  await page.getByRole("button", { name: "토큰 만들기 (본인 확인)" }).click();
  const reauth = page.locator("#reauth-password");
  if (await reauth.isVisible({ timeout: 3000 }).catch(() => false)) {
    await reauth.fill(PASSWORD);
    await page.getByRole("button", { name: "확인" }).click();
  }
  const secret = (await page.getByTestId("token-secret").textContent()) ?? "";
  expect(secret).toMatch(/^dsk_cap_/);
  await shot(page, "09-token-issued");
  await page.getByRole("button", { name: "확인했습니다" }).click();
  await expect(page.getByTestId("token-secret")).toHaveCount(0);
  await page.getByTestId("shortcut-guide").scrollIntoViewIfNeeded();
  await shot(page, "10-shortcut-guide");

  // 단축어가 보내는 요청 (세션 쿠키 없이)
  const ctx = await page
    .context()
    .browser()
    ?.newContext({ baseURL: new URL(page.url()).origin });
  if (ctx === undefined) throw new Error("no browser");
  const memo = `우유 사기 ${RUN}`;
  const res = await ctx.request.post("/api/capture", {
    headers: { authorization: `Bearer ${secret}` },
    data: { kind: "note", text: memo },
  });
  expect(res.status()).toBe(201);
  // 같은 토큰으로 다른 API는 안 된다
  const other = await ctx.request.get("/api/auth/me", {
    headers: { authorization: `Bearer ${secret}` },
  });
  expect(other.status()).toBe(401);
  const bad = await ctx.request.post("/api/capture", {
    headers: { authorization: `Bearer ${secret}x` },
    data: { kind: "note", text: "x" },
  });
  expect(bad.status()).toBe(401);
  await ctx.close();

  const inbox = await api<{ content: string }>(
    page,
    "GET",
    `/api/modules/notes/note?path=${encodeURIComponent("/Inbox/빠른 메모.md")}`,
  );
  expect(inbox.content).toContain(memo);
  // 목록에 마지막 사용 시각이 남는다. 셸은 /app 딥링크를 열고 주소를 /로 바꾸므로 새로고침 대신 다시 연다
  await page.goto("/app/settings?tab=capture");
  // 토큰 앞부분(base64url)에도 "-"가 나올 수 있으므로 마지막 사용 칸만 본다
  await expect(
    page
      .getByTestId("api-token-row")
      .filter({ hasText: `아이폰 ${RUN}` })
      .locator("td")
      .nth(2),
  ).not.toHaveText("-");
});

test("셸 강제 선택: 설정에서 데스크톱으로 바꾸면 작업표시줄, 자동으로 되돌린다 (T13.2)", async () => {
  await page.goto("/app/settings?tab=general");
  await page.getByTestId("shell-mode-desktop").click();
  await expect(page.getByTestId("taskbar")).toBeVisible();
  await page.goto("/app/settings?tab=general");
  await page.getByTestId("shell-mode-auto").click();
  await expect(shell(page)).toBeVisible();
});
