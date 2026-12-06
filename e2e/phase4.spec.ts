import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

// 4단계 완료 기준 (TASK): 외부 계정 2개 이상을 통합 받은편지함으로 보고, Gmail 별칭(Mailgun) 발송을 검증한다.
// phase1~3 spec이 설치/Google 연결을 끝낸 인스턴스를 전제로 한다 (같은 패스워드, Google OAuth 클라이언트 등록됨).
// 실제 계정 대신 가짜 Gmail(e2e/mock-google)과 테스트 메일 서버(GreenMail)를 쓴다 (SPEC 10절 8항, infra/compose.e2e.yaml).
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-4/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const MOCK = process.env["E2E_MOCK_GOOGLE"] ?? "http://localhost:9090";
const MAILBOX = process.env["E2E_GREENMAIL_API"] ?? "http://localhost:9091";
const GMAIL = "owner@gmail.com";
const ALIAS = "me@mydomain.test";
const ALICE = "alice@desk.test";

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({ viewport: { width: 1440, height: 900 } });

async function shot(p: Page, name: string) {
  if (SHOTS) await p.screenshot({ path: `docs/screenshots/phase-4/${name}.png` });
}

/** 이전 단계의 토스트가 화면을 가리지 않게 사라질 때까지 기다린다 */
async function noToasts(p: Page) {
  await expect(p.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
}

let page: Page;
let browserRef: Browser;
test.beforeAll(async ({ browser }) => {
  browserRef = browser;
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

async function closeWindows(p: Page) {
  await p.goto("/");
  await expect(p.getByTestId("desktop")).toBeVisible();
  await p.waitForTimeout(800);
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  while ((await close.count()) > 0) await close.first().click();
  await p.waitForTimeout(1500);
}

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

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const word = (s: string) => `=?UTF-8?B?${b64(s)}?=`;

const textPart = (ct: string, body: string) =>
  `Content-Type: ${ct}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(body)}`;

/** 테스트용 RFC 822 메일 */
function rfc822(o: {
  from: string;
  to: string;
  subject: string;
  date?: Date;
  text?: string;
  html?: string;
  attachment?: { name: string; content: string };
}): string {
  const boundary = `b-${Math.random().toString(36).slice(2)}`;
  const head = [
    `From: ${o.from}`,
    `To: ${o.to}`,
    `Subject: ${word(o.subject)}`,
    `Date: ${(o.date ?? new Date()).toUTCString()}`,
    `Message-ID: <${Math.random().toString(36).slice(2)}@example.test>`,
    "MIME-Version: 1.0",
  ];
  const parts = [textPart("text/plain", o.text ?? "본문")];
  if (o.html !== undefined) parts.push(textPart("text/html", o.html));
  let body: string;
  if (o.attachment === undefined && parts.length === 1) {
    head.push("Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64");
    body = b64(o.text ?? "본문");
  } else {
    const alt = `a-${boundary}`;
    const altBody = `Content-Type: multipart/alternative; boundary="${alt}"\r\n\r\n${parts.map((p) => `--${alt}\r\n${p}`).join("\r\n")}\r\n--${alt}--`;
    const attach =
      o.attachment === undefined
        ? []
        : [
            `Content-Type: text/plain; name="${o.attachment.name}"\r\nContent-Disposition: attachment; filename="${o.attachment.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(o.attachment.content)}`,
          ];
    head.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
    body = `${[altBody, ...attach].map((p) => `--${boundary}\r\n${p}`).join("\r\n")}\r\n--${boundary}--`;
  }
  return `${head.join("\r\n")}\r\n\r\n${body}\r\n`;
}

async function seed(req: APIRequestContext, user: string, raw: string, folder = "INBOX") {
  const res = await req.post(`${MOCK}/__test/mail/seed`, { data: { user, raw, folder } });
  expect(res.ok()).toBe(true);
}

interface Delivered {
  subject: string;
  mimeMessage: string;
}
async function mailbox(
  req: APIRequestContext,
  user: string,
  folder = "INBOX",
): Promise<Delivered[]> {
  const path = folder === "INBOX" ? "" : `${folder}/`;
  const res = await req.get(`${MAILBOX}/api/user/${encodeURIComponent(user)}/messages/${path}`);
  if (!res.ok()) return [];
  const body: unknown = await res.json();
  return Array.isArray(body)
    ? body.filter(
        (m): m is Delivered =>
          typeof m === "object" && m !== null && "subject" in m && "mimeMessage" in m,
      )
    : [];
}

async function gmailSent(req: APIRequestContext): Promise<Array<Record<string, unknown>>> {
  const body: unknown = await (await req.get(`${MOCK}/__test/gmail/sent`)).json();
  if (typeof body === "object" && body !== null && "items" in body && Array.isArray(body.items))
    return body.items.filter(
      (x): x is Record<string, unknown> => typeof x === "object" && x !== null,
    );
  return [];
}

test("계정 2개(IMAP + Gmail OAuth)를 연결하면 통합 받은편지함에 함께 보인다", async () => {
  const req = page.request;
  // 서버 쪽(다른 클라이언트에서 만든 것처럼) 폴더와 메일
  await req.post(`${MOCK}/__test/mail/folders`, {
    data: { user: ALICE, folders: ["Sent", "Trash", "Archive"] },
  });
  await req.post(`${MOCK}/__test/mail/folders`, {
    data: { user: GMAIL, folders: ["Sent", "Trash"] },
  });
  const now = Date.now();
  await seed(
    req,
    ALICE,
    rfc822({
      from: "재무팀 <finance@corp.test>",
      to: ALICE,
      subject: "4분기 보고서 검토 요청",
      date: new Date(now - 3 * 3600_000),
      text: "첨부한 보고서를 검토해 주세요.",
      html: '<h2 style="color:#c2185b">4분기 보고서</h2><p>첨부한 보고서를 <b>금요일까지</b> 검토해 주세요.</p><img src="https://tracker.corp.test/open.gif?id=42" width="1" height="1"><p style="background:url(https://tracker.corp.test/bg.png)">감사합니다.</p><script>alert("xss")</script>',
      attachment: { name: "report-q4.txt", content: "매출 120억" },
    }),
  );
  await seed(
    req,
    ALICE,
    rfc822({
      from: "김민수 <minsu@friends.test>",
      to: ALICE,
      subject: "주말 등산 갈래?",
      date: new Date(now - 26 * 3600_000),
      text: "토요일 아침 8시에 북한산 입구에서 보자!",
    }),
  );
  await seed(
    req,
    GMAIL,
    rfc822({
      from: "Dave Park <dave@desk.test>",
      to: ALIAS,
      subject: "도메인 문의드립니다",
      date: new Date(now - 1 * 3600_000),
      text: "mydomain.test 주소로 연락드립니다. 견적을 받을 수 있을까요?",
    }),
  );
  await seed(
    req,
    GMAIL,
    rfc822({
      from: "Google <no-reply@accounts.google.test>",
      to: GMAIL,
      subject: "보안 알림",
      date: new Date(now - 50 * 3600_000),
      text: "새 기기에서 로그인했습니다.",
    }),
  );

  await closeWindows(page);
  // IMAP 계정 추가 (앱 비밀번호 방식)
  await page.goto("/app/accounts");
  const acc = win(page, "accounts");
  await acc.getByRole("button", { name: "계정 추가" }).click();
  await page.getByRole("menuitem", { name: /IMAP/ }).click();
  const dlg = page.getByRole("dialog");
  await dlg.locator("#acc-label").fill("회사 메일");
  await dlg.locator("#acc-user").fill(ALICE);
  await dlg.locator("#imap-host").fill("greenmail");
  await dlg.locator("#imap-sec").click();
  await page.getByRole("option", { name: /암호화 없음/ }).click();
  await dlg.locator("#imap-port").fill("3143");
  await dlg.locator("#smtp-host").fill("greenmail");
  await dlg.locator("#smtp-sec").click();
  await page.getByRole("option", { name: /암호화 없음/ }).click();
  await dlg.locator("#smtp-port").fill("3025");
  await dlg.locator("#acc-pass").fill("app-password-1234");
  await dlg.getByRole("button", { name: "연결 테스트" }).click();
  await expect(dlg.getByTestId("test-result")).toContainText("✓ IMAP");
  await dlg.getByRole("button", { name: "저장 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(acc.getByTestId("account-card").filter({ hasText: ALICE })).toBeVisible();

  // Google 계정에 메일 권한 추가 (같은 동의 화면에서 여러 scope)
  const card = acc.getByTestId("account-card").filter({ hasText: GMAIL });
  await card.getByRole("button", { name: "다시 연결" }).click();
  const oauth = page.getByRole("dialog");
  await oauth.getByLabel("메일", { exact: true }).check();
  const popupPromise = page.waitForEvent("popup");
  await oauth.getByRole("button", { name: /Google로 계속/ }).click();
  await reauthIfNeeded(page);
  const popup = await popupPromise;
  await expect(popup.getByText("Gmail의 모든 메일 읽기, 작성, 전송, 삭제")).toBeVisible();
  await popup.locator("#allow").click();
  await popup.waitForEvent("close", { timeout: 10_000 }).catch(() => undefined);
  await expect(card).toContainText("메일", { timeout: 10_000 });

  // 메일 앱: 동기화 → 통합 받은편지함
  await closeWindows(page);
  await page.goto("/app/mail");
  const m = win(page, "mail");
  await m.getByRole("button", { name: "최대화" }).click();
  await m.getByRole("button", { name: "동기화" }).click();
  const rows = m.getByTestId("mail-row");
  await expect(rows.filter({ hasText: "도메인 문의드립니다" })).toBeVisible({ timeout: 30_000 });
  await expect(rows.filter({ hasText: "4분기 보고서 검토 요청" })).toBeVisible();
  await expect(rows.filter({ hasText: "주말 등산 갈래?" })).toBeVisible();
  await expect(rows.filter({ hasText: "보안 알림" })).toBeVisible();
  // 최신순, 두 계정이 섞여 있다
  await expect(rows.first()).toContainText("도메인 문의드립니다");
  await expect(m.getByTestId("mail-account")).toHaveCount(2);
  await expect(rows.filter({ hasText: "도메인 문의드립니다" })).toContainText(GMAIL);
  await expect(rows.filter({ hasText: "4분기 보고서" })).toContainText(ALICE);
  await expect(m.getByTestId("mail-folder").filter({ hasText: "보낸편지함" })).toHaveCount(2);
  await noToasts(page);
  await shot(page, "01-unified-inbox");

  // 계정별 보기
  await m
    .getByTestId("mail-account")
    .filter({ hasText: ALICE })
    .getByRole("button")
    .first()
    .click();
  await expect(rows).toHaveCount(2);
  await m.getByRole("button", { name: "통합 받은편지함" }).click();
  await expect(rows).toHaveCount(4);
});

test("HTML 메일: 정화 + 원격 이미지 차단(토글) + 첨부, 휴지통 이동은 원본 서버에 반영", async () => {
  const m = win(page, "mail");
  await m.getByTestId("mail-row").filter({ hasText: "4분기 보고서 검토 요청" }).click();
  const view = m.getByTestId("message-view");
  await expect(view.getByTestId("message-subject")).toHaveText("4분기 보고서 검토 요청");
  await expect(view.getByTestId("remote-banner")).toContainText("원격 이미지 2개를 차단했습니다");
  const body = m.frameLocator('[data-testid="mail-body"]');
  await expect(body.getByText("금요일까지")).toBeVisible();
  const iframe = m.getByTestId("mail-body");
  await expect(iframe).toHaveAttribute(
    "sandbox",
    "allow-same-origin allow-popups allow-popups-to-escape-sandbox",
  );
  const srcdoc = (await iframe.getAttribute("srcdoc")) ?? "";
  expect(srcdoc).not.toContain("tracker.corp.test");
  expect(srcdoc).not.toContain("<script");
  await expect(view.getByRole("link", { name: /report-q4\.txt/ })).toBeVisible();
  // 읽음 표시가 목록에 반영된다 (원본 서버에 먼저 STORE)
  await expect(m.getByTestId("mail-row").filter({ hasText: "4분기 보고서" })).toHaveAttribute(
    "data-unread",
    "false",
  );
  await noToasts(page);
  await shot(page, "02-reader-remote-blocked");

  await view.getByRole("button", { name: "원격 이미지 보기" }).click();
  await expect(view.getByTestId("remote-banner")).toBeHidden();
  await expect
    .poll(async () => (await m.getByTestId("mail-body").getAttribute("srcdoc")) ?? "")
    .toContain("/api/modules/mail/proxy?u=https%3A%2F%2Ftracker.corp.test");

  const dl = page.waitForEvent("download");
  await view.getByRole("link", { name: /report-q4\.txt/ }).click();
  expect((await dl).suggestedFilename()).toBe("report-q4.txt");

  // 휴지통으로: 서버의 Trash 메일함에 들어가야 한다 (Q4)
  await view.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(m.getByTestId("mail-row").filter({ hasText: "4분기 보고서" })).toHaveCount(0);
  await expect
    .poll(async () => (await mailbox(page.request, ALICE, "Trash")).map((x) => x.subject))
    .toContain("4분기 보고서 검토 요청");
});

test("보내는 주소: Gmail 별칭(Mailgun SMTP 연결)을 sendAs.list로 가져온다", async () => {
  const m = win(page, "mail");
  await m.getByRole("button", { name: "보내는 주소 관리" }).click();
  const dlg = page.getByTestId("identities-dialog");
  await expect(dlg.getByTestId("identity-row").filter({ hasText: ALICE })).toBeVisible();
  await expect(dlg.getByTestId("identity-row").filter({ hasText: GMAIL })).toBeVisible();
  await dlg.getByRole("button", { name: /Gmail 별칭 가져오기/ }).click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "smtp.mailgun.org" }),
  ).toBeVisible();
  const alias = dlg.getByTestId("identity-row").filter({ hasText: ALIAS });
  await expect(alias).toContainText("Desk 별칭");
  await expect(alias).toContainText("Gmail 경유");
  await expect(
    dlg.getByTestId("identity-row").filter({ hasText: "pending@mydomain.test" }),
  ).toContainText("Gmail 확인 대기");
  await page.waitForTimeout(300);
  await shot(page, "03-identities");
  await page.keyboard.press("Escape");
});

test("별칭으로 받은 메일에 답장: From 자동 선택 → Gmail 경유 발송 → Mailgun 릴레이 + 보낸편지함", async () => {
  const m = win(page, "mail");
  await m.getByTestId("mail-row").filter({ hasText: "도메인 문의드립니다" }).click();
  await m.getByTestId("message-view").getByRole("button", { name: "답장", exact: true }).click();
  const c = m.getByTestId("composer");
  await expect(c.getByRole("combobox", { name: "보내는 사람" })).toContainText(ALIAS);
  await expect(c.getByTestId("recipient-chip")).toContainText("dave@desk.test");
  await expect(c.locator("#mail-subject")).toHaveValue("Re: 도메인 문의드립니다");
  const editor = c.getByLabel("본문");
  await expect(editor).toContainText("님이 작성");
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("안녕하세요 Dave님, 견적서를 첨부합니다. 확인 부탁드립니다.");
  await c.getByLabel("첨부할 파일").setInputFiles({
    name: "견적서.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("견적: 월 10만원"),
  });
  await expect(c.getByTestId("draft-attachment")).toContainText("견적서.txt");
  await expect(c.getByTestId("draft-state")).toHaveAttribute("data-state", "saved", {
    timeout: 10_000,
  });
  await noToasts(page);
  await shot(page, "04-composer-reply-alias");

  await c.getByRole("button", { name: "보내기" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByTestId("send-summary")).toContainText(ALIAS);
  await expect(confirm.getByTestId("send-summary")).toContainText("Gmail 경유");
  await page.waitForTimeout(300);
  await shot(page, "05-send-confirm");
  await confirm.getByRole("button", { name: "보내기" }).click();
  // 화면 토스트와 서버 알림(mail.send) 토스트가 함께 보일 수 있다
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "메일을 보냈습니다" }).first(),
  ).toBeVisible();

  // 가짜 Gmail: 별칭의 smtpMsa(Mailgun)로 릴레이, 보낸편지함 사본
  await expect.poll(async () => (await gmailSent(page.request)).length).toBeGreaterThan(0);
  const sent = (await gmailSent(page.request)).find(
    (e) => e["subject"] === "Re: 도메인 문의드립니다",
  );
  expect(sent?.["originalFrom"]).toBe(ALIAS);
  expect(sent?.["from"]).toBe(ALIAS);
  expect(String(sent?.["route"])).toContain("smtp.mailgun.org");
  const delivered = (await mailbox(page.request, "dave@desk.test")).find(
    (x) => x.subject === "Re: 도메인 문의드립니다",
  );
  expect(delivered?.mimeMessage).toMatch(/^From: .*me@mydomain\.test/m);
  expect(delivered?.mimeMessage).toMatch(/^In-Reply-To: </m);
  expect(delivered?.mimeMessage).toMatch(/Content-Disposition: attachment/i);
  expect(delivered?.mimeMessage).not.toMatch(/^Bcc:/m);
  expect((await mailbox(page.request, GMAIL, "Sent")).map((x) => x.subject)).toContain(
    "Re: 도메인 문의드립니다",
  );
  if (SHOTS) {
    const view = await browserRef.newPage({ viewport: { width: 1100, height: 520 } });
    await view.goto(`${MOCK}/__view/gmail`);
    await view.screenshot({ path: "docs/screenshots/phase-4/06-gmail-sent-relay.png" });
    await view.close();
  }
  // 원본에 답장 표시
  await m.getByTestId("mail-row").filter({ hasText: "도메인 문의드립니다" }).click();
  await expect(m.getByTestId("message-view")).toBeVisible();
});

test("새 메일은 IDLE로 바로 받아 알림을 보낸다 (mail.new)", async () => {
  const m = win(page, "mail");
  await page.request.post(`${MOCK}/__test/mail/deliver`, {
    data: {
      from: "notice@shop.test",
      to: ALICE,
      raw: rfc822({
        from: "온라인 서점 <notice@shop.test>",
        to: ALICE,
        subject: "주문하신 책이 발송되었습니다",
        text: "『메일 서버 만들기』가 오늘 발송되었습니다.",
      }),
    },
  });
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "새 메일" });
  await expect(toast).toBeVisible({ timeout: 20_000 });
  await expect(
    m.getByTestId("mail-row").filter({ hasText: "주문하신 책이 발송되었습니다" }),
  ).toBeVisible();
  await shot(page, "07-new-mail-notification");
  const n = await page.request.get("/api/notifications");
  expect(JSON.stringify(await n.json())).toContain("mail.new");
});

test("새 메일 작성: 연락처 자동완성 + IMAP 계정 SMTP 발송 + 보낸편지함 사본(APPEND)", async () => {
  const m = win(page, "mail");
  await m.getByRole("button", { name: "새 메일" }).click();
  const c = m.getByTestId("composer");
  await c.getByRole("combobox", { name: "보내는 사람" }).click();
  await page.getByRole("option", { name: new RegExp(ALICE.replace(".", "\\.")) }).click();
  await c.getByLabel("받는 사람").fill("홍");
  const option = page.getByRole("option", { name: /홍길동/ });
  await expect(option).toBeVisible();
  await noToasts(page);
  await expect(option).toBeVisible();
  await shot(page, "08-composer-autocomplete");
  await option.click();
  await expect(c.getByTestId("recipient-chip")).toContainText("gildong@example.com");
  await c.locator("#mail-subject").fill("다음 주 회의 일정");
  await c.getByLabel("본문").click();
  await page.keyboard.type("화요일 오후 2시에 회의실 A에서 뵙겠습니다.");
  await c.getByRole("button", { name: "굵게" }).click();
  await page.keyboard.type(" 자료는 미리 공유드릴게요.");
  await expect(c.getByTestId("draft-state")).toHaveAttribute("data-state", "saved", {
    timeout: 10_000,
  });
  await c.getByRole("button", { name: "보내기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "보내기" }).click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "메일을 보냈습니다" }).first(),
  ).toBeVisible();
  await expect
    .poll(async () => (await mailbox(page.request, "gildong@example.com")).map((x) => x.subject))
    .toContain("다음 주 회의 일정");
  const got = (await mailbox(page.request, "gildong@example.com")).find(
    (x) => x.subject === "다음 주 회의 일정",
  );
  expect(got?.mimeMessage).toMatch(/^From: alice@desk\.test/m);
  // 일반 IMAP 서버는 SMTP 발송분을 저장하지 않으므로 IMAP APPEND로 사본을 남긴다 (T4.19)
  await expect
    .poll(async () => (await mailbox(page.request, ALICE, "Sent")).map((x) => x.subject))
    .toContain("다음 주 회의 일정");
  // 보낸편지함 폴더에서도 보인다
  await m
    .getByTestId("mail-account")
    .filter({ hasText: ALICE })
    .getByTestId("mail-folder")
    .filter({ hasText: "보낸편지함" })
    .click();
  await expect(m.getByTestId("mail-row").filter({ hasText: "다음 주 회의 일정" })).toBeVisible({
    timeout: 15_000,
  });
});
