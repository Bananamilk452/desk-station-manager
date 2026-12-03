import { expect, test, type Locator, type Page } from "@playwright/test";

// 5단계 완료 기준 (TASK): 한국어 검색 품질 확인 ADR, `@`, `=`, 통합 결과 스트리밍이 동작한다.
// phase1~4 spec이 설치/계정 연결을 끝낸 인스턴스를 전제로 한다 (같은 패스워드). compose에 meilisearch가 있어야 한다.
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-5/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const FILES = "/api/modules/files";

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let page: Page;

async function shot(p: Page, name: string) {
  if (SHOTS) await p.screenshot({ path: `docs/screenshots/phase-5/${name}.png` });
}

function origin(p: Page) {
  return { origin: new URL(p.url()).origin };
}

function spotlight(p: Page): Locator {
  return p.getByTestId("spotlight");
}

async function openSpotlight(p: Page, query = "") {
  // 닫히는 애니메이션 중인 창(data-state=closed)은 열린 것으로 보지 않는다
  const opened = p.locator("[data-testid=spotlight][data-state=open]");
  if (!(await opened.isVisible())) {
    await expect(spotlight(p)).toBeHidden();
    await p.keyboard.press("Control+k");
  }
  await expect(opened).toBeVisible();
  const input = spotlight(p).getByLabel("스포트라이트 검색");
  await input.fill(query);
  return input;
}

/** 검색 인덱스에 들어갈 때까지 기다린다 (작업 큐 → Meilisearch) */
async function waitIndexed(p: Page, q: string, source: string, id: string) {
  await expect
    .poll(
      async () => {
        const r = await p.request.get(
          `/api/search?q=${encodeURIComponent(q)}&sources=${source}&limit=10`,
        );
        const body = (await r.json()) as { results: Array<{ items: Array<{ id: string }> }> };
        return body.results.flatMap((x) => x.items.map((i) => i.id));
      },
      { timeout: 30_000, intervals: [500, 1000, 2000] },
    )
    .toContain(id);
}

async function closeWindows(p: Page) {
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  while ((await close.count()) > 0) await close.first().click();
  await expect(p.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
  });
  await page.goto("/login");
  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
  // 이전 단계 창과 토스트 정리
  await page.waitForTimeout(800);
  await closeWindows(page);
});
test.afterAll(async () => {
  await page.close();
});

test("검색 엔진 상태: /api/health와 설정 > 검색에 Meilisearch가 정상으로 보인다 (T5.11)", async () => {
  const health = (await (await page.request.get("/api/health")).json()) as {
    checks: Record<string, string>;
  };
  expect(health.checks["search"]).toBe("ok");
  const mods = (await (await page.request.get("/api/modules/health")).json()) as Record<
    string,
    { status: string }
  >;
  expect(mods["search"]?.status).toBe("ok");
});

test("Ctrl+K로 스포트라이트를 열고 닫는다. 빈 입력에는 앱과 접두사 안내가 보인다 (T5.13)", async () => {
  await page.keyboard.press("Control+k");
  await expect(spotlight(page)).toBeVisible();
  await expect(spotlight(page).getByText("> 액션 실행")).toBeVisible();
  await expect(spotlight(page).getByTestId("spotlight-item").first()).toBeVisible();
  await shot(page, "01-spotlight-empty");
  await page.keyboard.press("Escape");
  await expect(spotlight(page)).toBeHidden();
  // 작업표시줄 버튼으로도 연다
  await page.getByTestId("spotlight-button").click();
  await expect(spotlight(page)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("한국어 통합 검색: 메모/파일이 인덱스에 들어가고 소스별 결과가 스트리밍된다 (T5.7, T5.15)", async () => {
  // 메모 (notes API) 와 텍스트 파일 (files 업로드)
  const note = "/Notes/주간 회의록 12월.md";
  const put = await page.request.put("/api/modules/notes/note", {
    headers: origin(page),
    data: {
      path: "주간 회의록 12월.md",
      content:
        "---\ntitle: 주간 회의록 12월\ntags: [업무]\n---\n# 안건\n검색 기능 일정과 스포트라이트 배포 계획을 논의했다.",
      baseEtag: null,
    },
  });
  expect([200, 409]).toContain(put.status());
  await page.request.post(`${FILES}/mkdir`, {
    headers: origin(page),
    data: { dir: "/", name: "문서", parents: true },
  });
  const data = Buffer.from("돼지고기와 묵은지를 볶고 두부와 대파를 넣는다.", "utf8");
  const s = await page.request.post(`${FILES}/uploads`, {
    headers: origin(page),
    data: { dir: "/문서", name: "김치찌개 레시피.txt", size: data.length, conflict: "overwrite" },
  });
  const { id } = (await s.json()) as { id: string };
  await page.request.put(`${FILES}/uploads/${id}?offset=0`, { headers: origin(page), data });
  await page.request.post(`${FILES}/uploads/${id}/complete`, { headers: origin(page) });

  await waitIndexed(page, "회의록", "notes", `note:${note}`);
  await waitIndexed(page, "두부", "files", "file:/문서/김치찌개 레시피.txt");

  // SSE: 소스마다 results → done, 마지막 end
  const sse = await (
    await page.request.get(`/api/search/stream?q=${encodeURIComponent("회의록")}`)
  ).text();
  const events = [...sse.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
  expect(events.at(-1)).toBe("end");
  expect(events.filter((e) => e === "done").length).toBe(
    events.filter((e) => e === "results").length,
  );
  expect(sse).toContain(`"id":"note:${note}"`);

  await openSpotlight(page, "회의록");
  const results = spotlight(page).getByTestId("spotlight-results");
  await expect(results.getByText("메모", { exact: true })).toBeVisible();
  await expect(
    results
      .locator("[data-testid=spotlight-item][data-source=notes]")
      .filter({ hasText: "주간 회의록 12월" }),
  ).toBeVisible();
  // 하이라이트
  await expect(results.locator("mark").filter({ hasText: "회의" }).first()).toBeVisible();
  await results
    .locator("[data-testid=spotlight-item][data-source=notes]")
    .filter({ hasText: "주간 회의록 12월" })
    .hover();
  await expect(spotlight(page).getByTestId("spotlight-preview")).toContainText(
    "/Notes/주간 회의록 12월.md",
  );
  await shot(page, "02-unified-search-korean");

  // Enter로 메모 앱에서 연다
  await results
    .locator("[data-testid=spotlight-item][data-source=notes]")
    .filter({ hasText: "주간 회의록 12월" })
    .click();
  await expect(spotlight(page)).toBeHidden();
  await expect(page.locator('[data-testid=window][data-app="notes"]')).toBeVisible();
});

test("짧은 한국어 검색어(합성어 뒷부분)와 초성 검색 (T5.4, T5.9)", async () => {
  await openSpotlight(page, "찌개");
  const results = spotlight(page).getByTestId("spotlight-results");
  await expect(
    results.getByTestId("spotlight-item").filter({ hasText: "김치찌개 레시피.txt" }),
  ).toBeVisible();

  await openSpotlight(page, "ㄱㅊㅉㄱ");
  await expect(
    results.getByTestId("spotlight-item").filter({ hasText: "김치찌개 레시피.txt" }),
  ).toBeVisible();
  await openSpotlight(page, "ㅅㅈ");
  // 즉시 층(앱/설정)도 초성으로 찾는다
  await expect(
    results.getByTestId("spotlight-item").filter({ hasText: "설정" }).first(),
  ).toBeVisible();
  await openSpotlight(page, "ㅈㄱ ㅎㅇㄹ");
  await expect(
    results
      .locator("[data-testid=spotlight-item][data-source=notes]")
      .filter({ hasText: "주간 회의록 12월" }),
  ).toBeVisible();
  await shot(page, "03-chosung-search");
});

test("= 계산 (T5.17)", async () => {
  await openSpotlight(page, "=1,200 × 1.1 + sqrt(16)");
  await expect(spotlight(page).getByTestId("spotlight-mode")).toHaveText("계산");
  await expect(spotlight(page).getByTestId("calc-result")).toHaveText("1324");
  await shot(page, "04-calc");
  await openSpotlight(page, '=evaluate("1+1")');
  await expect(spotlight(page).getByTestId("spotlight-item").first()).toContainText(
    "쓸 수 없습니다",
  );
});

test("@ 연락처 (T5.18)", async () => {
  const created = await page.request.post("/api/modules/contacts/contacts", {
    headers: origin(page),
    data: {
      fn: "한예슬",
      org: "벚꽃상사",
      emails: [{ value: "yeseul@desk.test", type: "work" }],
      phones: [{ value: "010-2468-1357", type: "cell" }],
    },
  });
  expect(created.status()).toBe(200);
  const { uid } = (await created.json()) as { uid: string };
  await waitIndexed(page, "한예슬", "contacts", `contact:${uid}`);

  await openSpotlight(page, "@한예슬");
  await expect(spotlight(page).getByTestId("spotlight-mode")).toHaveText("연락처");
  const item = spotlight(page).getByTestId("spotlight-item").filter({ hasText: "한예슬" }).first();
  await expect(item).toBeVisible();
  await item.hover();
  await expect(spotlight(page).getByTestId("spotlight-preview")).toContainText("yeseul@desk.test");
  // 전화번호 숫자만으로도 찾는다
  await openSpotlight(page, "@01024681357");
  await expect(
    spotlight(page).getByTestId("spotlight-item").filter({ hasText: "한예슬" }).first(),
  ).toBeVisible();
  await openSpotlight(page, "@한예슬");
  await expect(
    spotlight(page).getByTestId("spotlight-item").filter({ hasText: "한예슬" }).first(),
  ).toBeVisible();
  await shot(page, "05-contacts");
});

test("자연어 일정: '내일 오후 3시 치과 예약'을 기본 캘린더에 추가한다 (T5.19)", async () => {
  await openSpotlight(page, "내일 오후 3시 치과 예약");
  const ev = spotlight(page)
    .getByTestId("spotlight-item")
    .filter({ hasText: "일정 추가: 치과 예약" });
  await expect(ev).toBeVisible();
  await expect(spotlight(page).getByTestId("spotlight-event-preview")).toContainText("오후 3:00");
  await shot(page, "06-natural-language-event");
  await page.keyboard.press("Enter");
  await expect(spotlight(page)).toBeHidden();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "일정을 추가했습니다" }),
  ).toBeVisible();

  const now = Date.now();
  const from = new Date(now).toISOString();
  const to = new Date(now + 3 * 86_400_000).toISOString();
  const list = (await (
    await page.request.get(`/api/modules/calendar/events?from=${from}&to=${to}`)
  ).json()) as { items: Array<{ title: string; start: string }> };
  const added = list.items.find((i) => i.title === "치과 예약");
  expect(added).toBeDefined();
  // 내일 15:00 KST = 06:00 UTC
  expect(added?.start).toMatch(/T06:00:00/);
});

test("> 액션, ? 에이전트/! 터미널 안내 (T5.16, T5.20, T5.21)", async () => {
  await openSpotlight(page, ">새 메일");
  const action = spotlight(page).getByTestId("spotlight-item").filter({ hasText: "새 메일 쓰기" });
  await expect(action).toBeVisible();
  await shot(page, "07-actions");
  await openSpotlight(page, "!ls -la");
  await page.keyboard.press("Enter");
  // 터미널 명령은 항상 확인을 거친다
  await expect(page.getByRole("alertdialog")).toContainText("ls -la");
  await page.getByRole("button", { name: "취소" }).click();
  await openSpotlight(page, "?오늘 일정");
  // 6단계에서 에이전트가 연결되었다 (T6.28, 실행은 phase6.spec.ts)
  await expect(spotlight(page).getByTestId("spotlight-preview")).toContainText("대화를 바로 시작");
  // 액션 실행: 새 메일 쓰기 창이 열린다
  await openSpotlight(page, ">새 메일");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-testid=window][data-app="mail"]')).toBeVisible();
});

test("설정 > 검색: 소스별 문서 수와 전체 재인덱싱 진행 (T5.6)", async () => {
  await closeWindows(page);
  await openSpotlight(page, "검색 인덱스");
  await spotlight(page)
    .getByTestId("spotlight-item")
    .filter({ hasText: "검색 (인덱스 상태" })
    .click();
  const w = page.locator('[data-testid=window][data-app="settings"]');
  await expect(w.getByTestId("search-engine-status")).toHaveText("정상");
  await w.getByRole("button", { name: "전체 재인덱싱" }).click();
  await expect(w.getByTestId("reindex-progress")).toContainText("재인덱싱을 마쳤습니다", {
    timeout: 60_000,
  });
  await expect(w.getByRole("row").filter({ hasText: "메모" })).toBeVisible();
  await shot(page, "08-settings-search");
  // 재인덱싱 뒤에도 검색된다
  await waitIndexed(page, "회의록", "notes", "note:/Notes/주간 회의록 12월.md");
});
