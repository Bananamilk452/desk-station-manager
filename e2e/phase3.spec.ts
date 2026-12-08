import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

// 3단계 완료 기준 (TASK): Google 일정이 양방향으로 반영되고, .vcf/CardDAV 가져오기가 된다.
// phase1.spec.ts가 설치를 끝낸 인스턴스를 전제로 한다 (같은 패스워드).
// Google은 실제 계정 대신 가짜 서버(e2e/mock-google, infra/compose.e2e.yaml)를 쓴다 (SPEC 10절 8항).
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-3/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const MOCK = process.env["E2E_MOCK_GOOGLE"] ?? "http://localhost:9090";
const CLIENT_ID = "mock-client-id.apps.googleusercontent.com";
const CLIENT_SECRET = "mock-client-secret-0123456789";

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({ viewport: { width: 1440, height: 900 } });

async function shot(p: Page, name: string) {
  if (SHOTS) await p.screenshot({ path: `docs/screenshots/phase-3/${name}.png` });
}

let page: Page;
let browserRef: Browser;
test.beforeAll(async ({ browser }) => {
  browserRef = browser;
  // 일정 시각을 결정적으로 확인하려고 브라우저 시간대를 서울로 고정한다
  page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
  });
  await page.goto("/login");
  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
});
test.afterAll(async () => {
  await page.close();
});

async function reset(p: Page) {
  await p.goto("/");
  await expect(p.getByTestId("desktop")).toBeVisible();
  await expect(p.getByTestId("health")).toHaveAttribute("data-status", "ok");
  await p.waitForTimeout(800);
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  while ((await close.count()) > 0) await close.first().click();
  // 창 배치 저장(디바운스)이 끝나야 다음 이동에서 닫은 창이 복원되지 않는다
  await p.waitForTimeout(1500);
}

/** 재인증이 필요하면 본인 확인 다이얼로그에 패스워드를 넣는다 */
async function reauthIfNeeded(p: Page) {
  const input = p.locator("#reauth-password");
  try {
    await input.waitFor({ state: "visible", timeout: 1500 });
  } catch {
    return;
  }
  await input.fill(PASSWORD);
  await p.getByRole("button", { name: "확인" }).click();
}

function win(p: Page, app: string): Locator {
  return p.locator(`[data-testid=window][data-app="${app}"]`);
}

function origin(p: Page) {
  return { origin: new URL(p.url()).origin };
}

function basic(user: string, pass: string) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

/** Date → 서울 벽시계 `YYYY-MM-DDTHH:mm` */
function wall(d: Date): string {
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16);
}

/** 서울 기준 날짜 (오늘 + n일) */
function seoulDate(offset: number): string {
  const d = new Date(Date.now() + 9 * 3600_000 + offset * 86_400_000);
  return d.toISOString().slice(0, 10);
}

async function mockEvents(req: APIRequestContext): Promise<Array<Record<string, unknown>>> {
  const res = await req.get(`${MOCK}/__test/events`);
  const body: unknown = await res.json();
  if (typeof body === "object" && body !== null && "items" in body && Array.isArray(body.items)) {
    return body.items.filter(
      (x): x is Record<string, unknown> => typeof x === "object" && x !== null,
    );
  }
  return [];
}

let davPassword = "";

test("연결된 계정: OAuth 앱 등록 → Google 연결(팝업 동의, 여러 scope) → 정상", async () => {
  await reset(page);
  await page.goto("/app/accounts?tab=oauth");
  const w = win(page, "accounts");
  await expect(w.getByTestId("redirect-uri")).toHaveText("http://localhost:8080/oauth/callback");
  const g = w.getByTestId("oauth-client-google");
  await g.getByLabel("클라이언트 ID").fill(CLIENT_ID);
  await g.getByLabel("클라이언트 보안 비밀번호").fill(CLIENT_SECRET);
  await g.getByRole("button", { name: "저장 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(g.getByText("등록됨")).toBeVisible();
  await shot(page, "01-accounts-oauth-setup");

  await w.getByRole("tab", { name: "계정" }).click();
  await w.getByRole("button", { name: "계정 추가" }).click();
  await page.getByRole("menuitem", { name: /Google/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("캘린더")).toBeChecked();
  await expect(dialog.getByLabel("연락처 가져오기")).toBeChecked();
  await page.waitForTimeout(400); // 다이얼로그 열림 애니메이션
  await shot(page, "02-accounts-oauth-connect");

  const popupPromise = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: /Google로 계속/ }).click();
  await reauthIfNeeded(page);
  const popup = await popupPromise;
  await popup.setViewportSize({ width: 560, height: 640 });
  await expect(popup.getByText("Desk Station에서 Google 계정에 액세스하려고 합니다")).toBeVisible();
  await expect(popup.getByText("모든 캘린더의 일정 보기, 수정, 공유, 삭제")).toBeVisible();
  if (SHOTS) await popup.screenshot({ path: "docs/screenshots/phase-3/03-google-consent.png" });
  await popup.locator("#allow").click();
  // 콜백 페이지가 code/state를 넘기고 원래 창에 알린 뒤 닫힌다
  await expect(popup.getByTestId("oauth-callback")).toHaveAttribute("data-state", "ok");
  if (SHOTS)
    await popup
      .screenshot({ path: "docs/screenshots/phase-3/04-oauth-callback.png" })
      .catch(() => undefined);
  await popup.waitForEvent("close", { timeout: 10_000 }).catch(() => undefined);

  const card = w.getByTestId("account-card").filter({ hasText: "owner@gmail.com" });
  await expect(card).toHaveAttribute("data-status", "ok");
  await expect(card).toContainText("캘린더");
  await expect(card).toContainText("연락처");
  await card.getByRole("button", { name: "연결 테스트" }).click();
  await expect(card).toContainText("토큰 갱신");
  await shot(page, "05-accounts-connected");
});

test("캘린더: Google 일정 표시, 웹 → Google 쓰기, Google → 웹 증분 동기화, 반복 일정 한 회차 수정", async () => {
  await reset(page);
  await page.goto("/app/calendar");
  const c = win(page, "calendar");
  await c.getByRole("button", { name: "최대화" }).click();
  await expect(c.getByTestId("calendar-item").filter({ hasText: "owner@gmail.com" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(c.getByTestId("calendar-item").filter({ hasText: "내 캘린더" })).toBeVisible();
  await expect(c.getByTestId("calendar-item").filter({ hasText: "대한민국의 휴일" })).toBeVisible();
  // 월간 보기에서 일정이 많은 날의 일정은 "+N개 더보기" 안에 숨는다(실행 날짜에 따라 다르다). 보이는 회차를 고른다
  await expect(c.getByText("팀 주간 회의").filter({ visible: true }).first()).toBeVisible();
  // 휴일 캘린더는 계정 캘린더보다 늦게 동기화될 수 있다
  await expect(c.getByText("기념일 (휴일)")).toBeVisible({ timeout: 30_000 });
  await shot(page, "06-calendar-month");

  // 웹에서 Google 캘린더에 일정 만들기
  await c.getByRole("button", { name: "새 일정" }).click();
  const dlg = page.getByTestId("event-dialog");
  await dlg.getByLabel("제목").fill("웹에서 만든 Google 일정");
  await dlg.getByLabel("캘린더").click();
  await page.getByRole("option", { name: /owner@gmail\.com/ }).click();
  await dlg.locator("#ev-start").fill(seoulDate(1));
  await dlg.getByLabel("시작 시각").fill("14:00");
  await dlg.locator("#ev-end").fill(seoulDate(1));
  await dlg.getByLabel("끝 시각").fill("15:30");
  await dlg.getByLabel("장소").fill("강남역 카페");
  await page.waitForTimeout(400); // 다이얼로그 열림 애니메이션
  await shot(page, "07-event-dialog");
  await dlg.getByRole("button", { name: "저장" }).click();
  await expect(page.getByTestId("event-dialog")).toBeHidden();
  await expect
    .poll(async () => (await mockEvents(page.request)).map((e) => e["summary"]))
    .toContain("웹에서 만든 Google 일정");
  const created = (await mockEvents(page.request)).find(
    (e) => e["summary"] === "웹에서 만든 Google 일정",
  );
  expect(created?.["start"]).toMatchObject({ dateTime: `${seoulDate(1)}T14:00:00` });

  // Google 쪽에서 추가한 일정 → 동기화하면 웹에 보인다 (syncToken 증분)
  await page.request.post(`${MOCK}/__test/events`, {
    data: {
      event: {
        id: "fromgoogle01",
        summary: "구글에서 추가한 일정",
        start: { dateTime: `${seoulDate(1)}T18:00:00+09:00`, timeZone: "Asia/Seoul" },
        end: { dateTime: `${seoulDate(1)}T19:00:00+09:00`, timeZone: "Asia/Seoul" },
      },
    },
  });
  await c.getByRole("button", { name: "지금 동기화" }).click();
  // 주 보기에서 확인한다 (월 보기는 하루에 일정이 많으면 "+N"으로 접힌다). 내일이 다음 주면 넘긴다
  await c.getByRole("tab", { name: "주", exact: true }).click();
  if (new Date(Date.now() + 9 * 3600_000).getUTCDay() === 6)
    await c.getByRole("button", { name: "다음" }).click();
  await expect(c.getByText("구글에서 추가한 일정").filter({ visible: true }).first()).toBeVisible();
  await expect(
    c.getByText("웹에서 만든 Google 일정").filter({ visible: true }).first(),
  ).toBeVisible();

  // 반복 일정의 이번 회차만 바꾸기 → Google 인스턴스 PATCH
  await c.getByRole("tab", { name: "월", exact: true }).click();
  await c.getByText("팀 주간 회의").filter({ visible: true }).first().click();
  const edit = page.getByTestId("event-dialog");
  await expect(edit.getByLabel("이 일정만")).toBeChecked();
  await edit.getByLabel("제목").fill("팀 주간 회의 (이번 주는 온라인)");
  await edit.getByRole("button", { name: "저장" }).click();
  await expect(page.getByTestId("event-dialog")).toBeHidden();
  await expect
    .poll(async () =>
      (await mockEvents(page.request)).some(
        (e) =>
          e["recurringEventId"] === "weeklysync01" &&
          e["summary"] === "팀 주간 회의 (이번 주는 온라인)",
      ),
    )
    .toBe(true);
  await c.getByRole("tab", { name: "월", exact: true }).click();
  await expect(c.getByText("팀 주간 회의 (이번 주는 온라인)")).toBeVisible();
  await expect(
    c.getByText("팀 주간 회의", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();

  await c.getByRole("tab", { name: "주", exact: true }).click();
  // 토스트가 사라진 뒤 찍는다
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shot(page, "08-calendar-week-synced");

  // Google 쪽 화면 (목 서버)
  const g = await browserRef.newPage({ viewport: { width: 720, height: 560 } });
  await g.goto(`${MOCK}/__view`);
  await expect(g.getByText("웹에서 만든 Google 일정")).toBeVisible();
  await expect(g.getByText("팀 주간 회의 (이번 주는 온라인)")).toBeVisible();
  if (SHOTS) await g.screenshot({ path: "docs/screenshots/phase-3/09-google-side.png" });
  await g.close();
});

test("Outlook: Microsoft 연결 → Outlook 캘린더 표시(calendarView delta) → 회차 수정/새 일정이 Graph에 반영", async () => {
  await reset(page);
  await page.goto("/app/accounts?tab=oauth");
  const w = win(page, "accounts");
  const ms = w.getByTestId("oauth-client-microsoft");
  await ms.getByLabel("클라이언트 ID").fill("mock-ms-client-id-0000");
  await ms.getByLabel("클라이언트 보안 비밀번호").fill("mock-ms-client-secret-0000");
  await ms.getByLabel("테넌트").fill("consumers");
  await ms.getByRole("button", { name: "저장 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(ms.getByText("등록됨")).toBeVisible();

  await w.getByRole("tab", { name: "계정" }).click();
  await w.getByRole("button", { name: "계정 추가" }).click();
  await page.getByRole("menuitem", { name: /Microsoft/ }).click();
  const popupPromise = page.waitForEvent("popup");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Microsoft로 계속/ })
    .click();
  await reauthIfNeeded(page);
  const popup = await popupPromise;
  await popup.setViewportSize({ width: 560, height: 560 });
  await expect(popup.getByText("일정에 대한 모든 권한")).toBeVisible();
  if (SHOTS) await popup.screenshot({ path: "docs/screenshots/phase-3/16-outlook-consent.png" });
  // 동의 URL은 테넌트 경로와 PKCE를 쓴다
  expect(popup.url()).toContain("/consumers/oauth2/v2.0/authorize");
  expect(popup.url()).toContain("code_challenge_method=S256");
  await popup.locator("#allow").click();
  await expect(popup.getByTestId("oauth-callback")).toHaveAttribute("data-state", "ok");
  await popup.waitForEvent("close", { timeout: 10_000 }).catch(() => undefined);
  const card = w.getByTestId("account-card").filter({ hasText: "owner@outlook.com" });
  await expect(card).toHaveAttribute("data-status", "ok");
  await expect(card).toContainText("캘린더");

  await reset(page);
  await page.goto("/app/calendar");
  const c = win(page, "calendar");
  await expect(c.getByTestId("calendar-item").filter({ hasText: "Outlook 캘린더" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(c.getByText("Outlook 1:1 미팅").filter({ visible: true }).first()).toBeVisible();
  await expect(c.getByText("Outlook 저녁 약속").filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shot(page, "17-calendar-outlook");

  // 반복 일정의 이번 회차만 바꾸기 → Graph 인스턴스 PATCH
  await c.getByText("Outlook 1:1 미팅").filter({ visible: true }).first().click();
  const dlg = page.getByTestId("event-dialog");
  await expect(dlg.getByLabel("이 일정만")).toBeChecked();
  await dlg.getByLabel("제목").fill("Outlook 1:1 미팅 (이번 주는 카페)");
  await dlg.getByRole("button", { name: "저장" }).click();
  await expect(page.getByTestId("event-dialog")).toBeHidden();
  const msEvents = async () => {
    const res = await page.request.get(`${MOCK}/__test/ms-events`);
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && "items" in body && Array.isArray(body.items)
      ? body.items.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
      : [];
  };
  await expect
    .poll(async () =>
      (await msEvents()).some(
        (e) => e["subject"] === "Outlook 1:1 미팅 (이번 주는 카페)" && e["type"] === "exception",
      ),
    )
    .toBe(true);
  await expect(c.getByText("Outlook 1:1 미팅 (이번 주는 카페)")).toBeVisible();
  await expect(
    c.getByText("Outlook 1:1 미팅", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();

  // 웹에서 Outlook 캘린더에 새 일정
  const created = await page.request.post("/api/modules/calendar/events", {
    headers: origin(page),
    data: {
      calendarId: (await calendarIdByName(page.request, "Outlook 캘린더")) ?? "",
      title: "웹에서 만든 Outlook 일정",
      allDay: false,
      start: `${seoulDate(4)}T09:00`,
      end: `${seoulDate(4)}T10:00`,
      tz: "Asia/Seoul",
      reminders: [10],
    },
  });
  expect(created.status()).toBe(200);
  const made = (await msEvents()).find((e) => e["subject"] === "웹에서 만든 Outlook 일정");
  expect(made?.["start"]).toMatchObject({ timeZone: "UTC", dateTime: `${seoulDate(4)}T00:00:00` });
});

test("DAV: 앱 비밀번호 발급(재인증) → 폰(CardDAV/CalDAV)에서 쓴 것이 웹에 보인다", async () => {
  await reset(page);
  await page.goto("/app/settings?tab=dav");
  const s = win(page, "settings");
  await expect(s.getByTestId("dav-url")).toHaveText("http://localhost:8080/dav/");
  await s.getByLabel("기기 이름").fill("테스트 폰 (DAVx⁵)");
  await s.getByRole("button", { name: /앱 비밀번호 만들기/ }).click();
  await reauthIfNeeded(page);
  davPassword = (await s.getByTestId("dav-password").innerText()).trim();
  expect(davPassword).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/);
  await shot(page, "10-settings-dav");

  const req = page.request;
  const auth = { authorization: basic("desk", davPassword) };
  // 인증 없음/메인 패스워드는 거부
  expect(
    (await req.fetch("/dav/desk/", { method: "PROPFIND", headers: { depth: "0" } })).status(),
  ).toBe(401);
  expect(
    (
      await req.fetch("/dav/desk/", {
        method: "PROPFIND",
        headers: { depth: "0", authorization: basic("desk", PASSWORD) },
      })
    ).status(),
  ).toBe(401);
  // DAVx⁵가 하는 것처럼: 홈 탐색 → 컬렉션 목록
  const wk = await req.fetch("/.well-known/carddav", { method: "PROPFIND", maxRedirects: 0 });
  expect(wk.status()).toBe(301);
  const home = await req.fetch("/dav/desk/", {
    method: "PROPFIND",
    headers: { ...auth, depth: "1" },
  });
  expect(home.status()).toBe(207);
  const homeXml = await home.text();
  expect(homeXml).toContain("/dav/desk/calendar/");
  expect(homeXml).toContain("/dav/desk/contacts/");

  // 폰에서 연락처와 일정을 추가
  const vcf =
    "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:phone-e2e-1\r\nFN:홍길동\r\nN:홍;길동;;;\r\nTEL;TYPE=CELL:010-1234-5678\r\nEND:VCARD\r\n";
  expect(
    (
      await req.fetch("/dav/desk/contacts/phone-e2e-1.vcf", {
        method: "PUT",
        headers: { ...auth, "content-type": "text/vcard" },
        data: vcf,
      })
    ).status(),
  ).toBe(201);
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//DAVx5//EN\r\nBEGIN:VEVENT\r\nUID:phone-e2e-ev\r\nDTSTAMP:20261201T000000Z\r\nDTSTART;TZID=Asia/Seoul:${seoulDate(2).replaceAll("-", "")}T120000\r\nDTEND;TZID=Asia/Seoul:${seoulDate(2).replaceAll("-", "")}T130000\r\nSUMMARY:폰에서 만든 점심\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  expect(
    (
      await req.fetch("/dav/desk/calendar/phone-e2e-ev.ics", {
        method: "PUT",
        headers: { ...auth, "content-type": "text/calendar" },
        data: ics,
      })
    ).status(),
  ).toBe(201);

  // 웹 캘린더/연락처에 반영
  await reset(page);
  await page.goto("/app/calendar");
  const c = win(page, "calendar");
  await c.getByRole("button", { name: "지금 동기화" }).click();
  await expect(c.getByText("폰에서 만든 점심").filter({ visible: true }).first()).toBeVisible();

  // 웹에서 로컬 캘린더에 만든 일정은 폰(DAV)에서 보인다
  const created = await req.post("/api/modules/calendar/events", {
    headers: origin(page),
    data: {
      calendarId: (await calendarIdByName(req, "내 캘린더")) ?? "",
      title: "웹에서 만든 로컬 일정",
      allDay: true,
      start: seoulDate(3),
      end: seoulDate(4),
      tz: "Asia/Seoul",
      reminders: [],
    },
  });
  expect(created.status()).toBe(200);
  const list = await req.fetch("/dav/desk/calendar/", {
    method: "REPORT",
    headers: { ...auth, depth: "1", "content-type": "application/xml" },
    data: '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>',
  });
  expect(await list.text()).toContain("웹에서 만든 로컬 일정");

  await page.goto("/app/contacts");
  const ct = win(page, "contacts");
  await ct.getByRole("button", { name: "새로 고침" }).click();
  await expect(ct.getByTestId("contact-row").filter({ hasText: "홍길동" })).toBeVisible();
});

async function calendarIdByName(req: APIRequestContext, name: string): Promise<string | null> {
  const res = await req.get("/api/modules/calendar/calendars");
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || !("items" in body) || !Array.isArray(body.items))
    return null;
  for (const it of body.items) {
    if (
      typeof it === "object" &&
      it !== null &&
      "name" in it &&
      it.name === name &&
      "id" in it &&
      typeof it.id === "string"
    )
      return it.id;
  }
  return null;
}

test("연락처: .vcf 가져오기(중복 감지/병합 미리보기), Google 연락처 가져오기, 중복 합치기", async () => {
  await reset(page);
  await page.goto("/app/contacts");
  const ct = win(page, "contacts");
  await ct.getByRole("button", { name: "최대화" }).click();
  await expect(ct.getByTestId("contact-row").filter({ hasText: "홍길동" })).toBeVisible();

  // 폰에서 내보낸 .vcf: 홍길동(같은 번호, 다른 형식 → 합치기), 강감찬 두 장(파일 안 중복), 새 사람
  const vcf = [
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:홍길동\r\nTEL;TYPE=CELL:+82 10-1234-5678\r\nEMAIL:gildong@example.com\r\nORG:활빈당\r\nEND:VCARD",
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:강감찬\r\nTEL:010-5555-6666\r\nEND:VCARD",
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:강감찬\r\nTEL:01055556666\r\nEMAIL:kang@example.com\r\nEND:VCARD",
    "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:이순신\r\nN:이;순신;;;\r\nTEL;VALUE=uri;TYPE=cell:tel:+82-10-3333-4444\r\nBDAY:1545-04-28\r\nEND:VCARD",
    "",
  ].join("\r\n");
  await ct.getByRole("button", { name: "가져오기" }).click();
  const dlg = page.getByTestId("import-dialog");
  await dlg
    .getByTestId("import-file")
    .setInputFiles({ name: "phone-export.vcf", mimeType: "text/vcard", buffer: Buffer.from(vcf) });
  await expect(dlg.getByTestId("import-summary")).toContainText("3명");
  await expect(dlg.getByTestId("import-summary")).toContainText("파일 안 중복 1건");
  await expect(dlg.getByTestId("merge-preview")).toContainText("활빈당");
  await page.waitForTimeout(400); // 다이얼로그 열림 애니메이션
  await shot(page, "11-contacts-import-preview");
  await dlg.getByRole("button", { name: "가져오기" }).click();
  await expect(page.getByTestId("import-dialog")).toBeHidden();
  await expect(ct.getByTestId("contact-row")).toHaveCount(3);

  // Google People 가져오기: 홍길동은 번호가 같아 합치기 제안
  await ct.getByRole("button", { name: "가져오기" }).click();
  const gd = page.getByTestId("import-dialog");
  await gd.getByRole("tab", { name: "연결된 계정" }).click();
  await gd.getByRole("combobox", { name: "계정" }).click();
  await page.getByRole("option", { name: /Google People/ }).click();
  await gd.getByRole("button", { name: "불러오기" }).click();
  await expect(gd.getByTestId("import-summary")).toContainText("3명");
  await expect(gd.getByTestId("import-preview")).toContainText("김민지");
  await expect(gd.getByTestId("import-preview")).toContainText("전화 같음");
  await page.waitForTimeout(400); // 다이얼로그 열림 애니메이션
  await shot(page, "12-contacts-google-import");
  await gd.getByRole("button", { name: "가져오기" }).click();
  await expect(page.getByTestId("import-dialog")).toBeHidden();
  await expect(ct.getByTestId("contact-row")).toHaveCount(5);

  await ct.getByTestId("contact-row").filter({ hasText: "홍길동" }).click();
  const detail = ct.getByTestId("contact-detail");
  await expect(detail).toContainText("활빈당");
  await expect(detail).toContainText("+821012345678");
  await expect(detail).toContainText("gildong@gmail.com");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 10_000 });
  await shot(page, "13-contacts-detail");

  // 기존 연락처끼리의 중복: 같은 이메일로 하나 더 만든 뒤 합치기
  await page.request.post("/api/modules/contacts/contacts", {
    headers: origin(page),
    data: { fn: "Kang Gamchan", emails: [{ value: "KANG@example.com", type: "work" }] },
  });
  await ct.getByRole("button", { name: "새로 고침" }).click();
  await expect(ct.getByTestId("contact-row")).toHaveCount(6);
  await ct.getByRole("button", { name: "중복 찾기" }).click();
  const dd = page.getByTestId("duplicates-dialog");
  await expect(dd).toContainText("Kang Gamchan");
  await expect(dd).toContainText("이메일 같음");
  await page.waitForTimeout(400); // 다이얼로그 열림 애니메이션
  await shot(page, "14-contacts-duplicates");
  await dd.getByRole("button", { name: "합치기" }).click();
  await expect(dd).toContainText("중복이 없습니다");
  await dd.getByRole("button", { name: "닫기" }).click();
  await expect(ct.getByTestId("contact-row")).toHaveCount(5);

  // 다른 모듈용 조회 API (자동완성)
  const lookup = await page.request.get("/api/modules/contacts/lookup?q=5555");
  expect(await lookup.text()).toContain("강감찬");
});

test("리마인더: 일정 시작 전 알림이 알림 센터에 온다 (작업 큐 스케줄)", async () => {
  test.setTimeout(240_000);
  await reset(page);
  const req = page.request;
  const calId = (await calendarIdByName(req, "내 캘린더")) ?? "";
  const start = new Date(Date.now() + 11 * 60_000 + 30_000);
  const end = new Date(start.getTime() + 30 * 60_000);
  const res = await req.post("/api/modules/calendar/events", {
    headers: origin(page),
    data: {
      calendarId: calId,
      title: "곧 시작하는 회의",
      allDay: false,
      start: wall(start),
      end: wall(end),
      tz: "Asia/Seoul",
      location: "회의실 B",
      reminders: [10],
    },
  });
  expect(res.status()).toBe(200);
  await expect
    .poll(
      async () => {
        const n = await req.get("/api/notifications");
        return n.text();
      },
      { timeout: 200_000, intervals: [5_000] },
    )
    .toContain("곧 시작하는 회의");
  await page.getByRole("button", { name: /알림 센터/ }).click();
  await expect(page.getByRole("dialog", { name: "알림 센터" })).toContainText("곧 시작하는 회의");
  await page.waitForTimeout(500);
  await shot(page, "15-calendar-reminder");
});
