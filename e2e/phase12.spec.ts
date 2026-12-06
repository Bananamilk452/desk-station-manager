import { createHmac } from "node:crypto";
import { expect, request, test, type Locator, type Page } from "@playwright/test";

// 12단계 완료 기준 (TASK): "매일 아침 8시 브리핑" 규칙이 돌고, "메일이 오면 일정 등록 제안"이 승인 알림으로 오며,
// 드라이런으로 미리 확인한다. 허용 목록 밖의 쓰기와 destructive/external 동작은 자동 실행되지 않는다(통합 테스트).
// 대시보드 위젯 배치가 기기별로 저장된다.
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-12/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const RUN = Date.now().toString(36).slice(-5);

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let page: Page;

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  await expect(p.getByRole("menu")).toHaveCount(0);
  await p.waitForTimeout(500);
  await p.screenshot({ path: `docs/screenshots/phase-12/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const win = (p: Page, app: string): Locator => p.locator(`[data-testid=window][data-app="${app}"]`);

async function api<T>(
  p: Page,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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

async function reauth(p: Page) {
  await api(p, "POST", "/api/auth/reauth/password", { password: PASSWORD });
}

async function reauthIfNeeded(p: Page) {
  const input = p.locator("#reauth-password");
  try {
    await input.waitFor({ state: "visible", timeout: 2500 });
  } catch {
    return;
  }
  await input.fill(PASSWORD);
  await p.getByRole("button", { name: "확인" }).click();
}

async function closeWindows(p: Page) {
  await p.goto("/");
  await expect(p.getByTestId("desktop")).toBeVisible();
  await p.waitForTimeout(600);
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  for (let i = 0; i < 10 && (await close.count()) > 0; i++)
    await close.first().dispatchEvent("click");
  await expect(p.getByTestId("window")).toHaveCount(0);
  await p.waitForTimeout(1200);
}

async function openApp(p: Page, appId: string, params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString();
  await p.goto(`/app/${appId}${qs === "" ? "" : `?${qs}`}`);
  await expect(win(p, appId)).toBeVisible();
}

interface Rule {
  id: string;
  name: string;
  webhook: { url: string; hasSecret: boolean } | null;
}
interface RunItem {
  id: string;
  ruleId: string | null;
  status: string;
}

const MOCK_GOOGLE = process.env["E2E_MOCK_GOOGLE"] ?? "http://localhost:9090";
const ALICE = "alice@desk.test";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** 테스트 메일 서버(GreenMail) 받은편지함에 메일을 넣는다 (가짜 Google의 시험용 경로) */
async function seedMail(p: Page, subject: string, text: string) {
  const raw = [
    "From: 거래처 담당자 <buyer@client.test>",
    `To: ${ALICE}`,
    `Subject: =?UTF-8?B?${b64(subject)}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${Math.random().toString(36).slice(2)}@client.test>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(text),
    "",
  ].join("\r\n");
  const res = await p.request.post(`${MOCK_GOOGLE}/__test/mail/seed`, {
    data: { user: ALICE, raw, folder: "INBOX" },
  });
  expect(res.ok()).toBe(true);
}

const deviceId = (p: Page) => p.evaluate(() => localStorage.getItem("desk.deviceId") ?? "");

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
  // 다시 돌려도 같은 상태에서 시작한다: 지난 실행의 규칙과 이 기기의 위젯 배치를 지운다
  for (const r of (await api<{ items: Rule[] }>(page, "GET", "/api/automation/rules")).items)
    await api(page, "DELETE", `/api/automation/rules/${r.id}`);
  await api(page, "PUT", "/api/settings/automation", { values: { paused: false } });
  // 지난 단계가 남긴 AI 금지 폴더를 지운다 (로그인 직후라 재인증이 유효하다)
  for (const x of (await api<{ items: Array<{ id: string }> }>(page, "GET", "/api/ai-policies"))
    .items)
    await api(page, "DELETE", `/api/ai-policies/${x.id}`);
  await api(
    page,
    "PUT",
    "/api/settings/dashboard",
    { values: { layout: null, hideContent: false } },
    {
      "x-desk-device": await deviceId(page),
    },
  );
  await closeWindows(page);
});

test.afterAll(async () => {
  await page.close();
});

test("대시보드: 처음 보는 기기는 기본 위젯, 편집(제거/내용 가리기)이 이 기기에만 저장된다 (T12.16~T12.20)", async () => {
  const dash = page.getByTestId("dashboard");
  await expect(dash).toBeVisible();
  for (const id of [
    "calendar.today",
    "tasks.today",
    "mail.unread",
    "agent.status",
    "llm-settings.cost",
    "monitor.system",
    "monitor.backup",
    "automation.recent",
  ])
    await expect(dash.locator(`[data-widget="${id}"]`)).toBeVisible();
  // 14단계 전 백업 위젯은 "미구성"
  await expect(page.getByTestId("backup-widget")).toContainText("미구성");
  await page.waitForTimeout(1500);
  await shot(page, "01-dashboard");

  await page.getByTestId("dashboard-edit").click();
  await expect(page.getByTestId("dashboard-toolbar")).toBeVisible();
  await dash
    .locator('[data-widget="monitor.backup"]')
    .getByRole("button", { name: /제거/ })
    .click();
  await expect(dash.locator('[data-widget="monitor.backup"]')).toHaveCount(0);
  await page.getByTestId("dashboard-toolbar").getByLabel("내용 가리기").click();
  await shot(page, "02-dashboard-edit");
  await page.getByTestId("dashboard-toolbar").getByRole("button", { name: "완료" }).click();

  // 저장된 배치: 이 기기(device ID)에만
  const dev = await deviceId(page);
  await expect
    .poll(async () => {
      const s = await api<{
        values: { layout: Array<{ widget: string }> | null; hideContent: boolean };
      }>(page, "GET", "/api/settings/dashboard", undefined, { "x-desk-device": dev });
      return (
        s.values.layout !== null &&
        !s.values.layout.some((x) => x.widget === "monitor.backup") &&
        s.values.hideContent
      );
    })
    .toBe(true);
  const other = await api<{ values: { layout: unknown } }>(
    page,
    "GET",
    "/api/settings/dashboard",
    undefined,
    {
      "x-desk-device": "other-device-1234",
    },
  );
  expect(other.values.layout).toBeNull();
  await page.reload();
  await expect(page.getByTestId("dashboard")).toBeVisible();
  await expect(page.locator('[data-widget="tasks.today"]')).toBeVisible();
  await expect(page.locator('[data-widget="monitor.backup"]')).toHaveCount(0);
  // 되돌린다
  await api(
    page,
    "PUT",
    "/api/settings/dashboard",
    { values: { layout: null, hideContent: false } },
    {
      "x-desk-device": dev,
    },
  );
});

test("매일 아침 8시 브리핑: 템플릿 → 드라이런(쓰기 없음) → 저장(허용 목록은 본인 확인) → 실행 (T12.12~T12.14)", async () => {
  await closeWindows(page);
  await openApp(page, "automation");
  const w = win(page, "automation");
  await w.getByTestId("template-menu").click();
  await page.getByRole("menuitem", { name: /매일 아침 8시 브리핑/ }).click();
  const editor = w.getByTestId("rule-editor");
  await expect(editor.getByTestId("schedule-editor")).toBeVisible();
  await expect(editor.getByTestId("step-card")).toHaveCount(6);
  await editor.getByLabel("규칙 이름").fill(`매일 아침 8시 브리핑 ${RUN}`);

  await editor.getByTestId("rule-dry-run").click();
  await expect(editor.getByTestId("dry-run-result")).toBeVisible({ timeout: 30_000 });
  const dry = (id: string) =>
    editor.locator(`[data-testid=step-card][data-step="${id}"] [data-testid=dry-step]`);
  await expect(dry("tasks")).toHaveAttribute("data-status", "done");
  await expect(dry("summary")).toHaveAttribute("data-status", "done");
  // 쓰기/알림은 미리보기만
  await expect(dry("notify")).toHaveAttribute("data-status", "preview");
  await expect(dry("note")).toHaveAttribute("data-status", "preview");
  await expect(dry("note")).toContainText("브리핑");
  await editor.locator('[data-step="note"]').scrollIntoViewIfNeeded();
  await shot(page, "03-rule-editor-dry-run");
  // 드라이런은 메모를 만들지 않는다
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
  const noteRes = await page.request.get(
    `/api/modules/notes/note?path=${encodeURIComponent(`브리핑/${today}.md`)}`,
  );
  const before = noteRes.ok() ? ((await noteRes.json()) as { content: string }).content : "";

  // 허용 목록(append_note)이 있어 저장할 때 본인 확인을 거친다
  await editor.getByTestId("rule-save").click();
  await reauthIfNeeded(page);
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "저장했습니다" }),
  ).toBeVisible();
  await expect(editor.getByTestId("next-runs")).toContainText("다음 실행");
  const rule = (await api<{ items: Rule[] }>(page, "GET", "/api/automation/rules")).items.find(
    (r) => r.name.endsWith(RUN),
  );
  expect(rule).toBeDefined();
  const audit = await api<{ items: Array<{ action: string }> }>(
    page,
    "GET",
    "/api/audit?action=automation.allowlist&limit=5",
  );
  expect(audit.items.length).toBeGreaterThan(0);

  await editor.getByRole("button", { name: "지금 실행" }).click();
  await expect
    .poll(
      async () => {
        const runs = await api<{ items: RunItem[] }>(
          page,
          "GET",
          `/api/automation/runs?ruleId=${rule?.id ?? ""}`,
        );
        return runs.items[0]?.status;
      },
      { timeout: 60_000 },
    )
    .toBe("completed");
  const note = await api<{ content: string }>(
    page,
    "GET",
    `/api/modules/notes/note?path=${encodeURIComponent(`브리핑/${today}.md`)}`,
  );
  expect(note.content.length).toBeGreaterThan(before.length);
  expect(note.content).toContain("아침 브리핑");

  await w.getByRole("tab", { name: /실행 기록/ }).click();
  await w.getByTestId("run-item").first().click();
  const detail = w.getByTestId("run-detail");
  await expect(detail.getByTestId("run-status").first()).toHaveAttribute(
    "data-status",
    "completed",
  );
  await expect(detail.getByTestId("run-step")).toHaveCount(6);
  await shot(page, "04-run-detail");
});

test("메일 → 일정 등록 제안: 새 메일이 오면 승인 알림이 오고, 승인하면 일정이 생긴다 (T12.4, T12.8, T12.14)", async () => {
  await reauth(page);
  const rule = await api<Rule>(page, "POST", "/api/automation/rules", {
    name: `메일 → 일정 등록 제안 ${RUN}`,
    trigger: { type: "mail.new", config: { subjectContains: `회의 ${RUN}` } },
    steps: [
      {
        id: "extract",
        name: "일정 추출",
        action: "automation.ai",
        input: { action: "extract", target: { kind: "mail", id: "{{trigger.mail.id}}" } },
      },
      {
        id: "event",
        name: "일정 등록 (제안)",
        action: "calendar.create_event",
        when: "steps.extract.events.0",
        input: {
          title: "{{steps.extract.events.0.title}}",
          start: "{{steps.extract.events.0.start}}",
          end: "{{steps.extract.events.0.end ?? steps.extract.events.0.start}}",
          description: "메일에서 등록: {{trigger.mail.subject}}",
        },
      },
    ],
  });
  // 첫 동기화(받은편지함이 비어 있던 상태)는 트리거하지 않으므로 먼저 한 통을 받아 둔다
  await seedMail(page, `안녕하세요 ${RUN}`, "인사 메일");
  await api(page, "POST", "/api/modules/mail/sync", {});
  // 테스트 메일 서버에 새 메일을 넣고 동기화한다 → mail.new 트리거
  await seedMail(
    page,
    `다음 주 회의 ${RUN} 안내`,
    "다음 주 화요일 오후 2시에 견적 미팅을 하면 좋겠습니다.",
  );
  await api(page, "POST", "/api/modules/mail/sync", {});
  let runId = "";
  await expect
    .poll(
      async () => {
        const runs = await api<{ items: RunItem[] }>(
          page,
          "GET",
          `/api/automation/runs?ruleId=${rule.id}`,
        );
        runId = runs.items[0]?.id ?? "";
        return runs.items[0]?.status;
      },
      { timeout: 60_000 },
    )
    .toBe("waiting_approval");
  // 승인 알림 (automation.approval)
  const notes = await api<{ items: Array<{ category: string; title: string }> }>(
    page,
    "GET",
    "/api/notifications?limit=20",
  );
  expect(
    notes.items.some((n) => n.category === "automation.approval" && n.title.includes("제안")),
  ).toBe(true);

  await closeWindows(page);
  await openApp(page, "automation", { run: runId });
  const w = win(page, "automation");
  const detail = w.getByTestId("run-detail");
  await expect(detail.getByTestId("approval-actions")).toBeVisible();
  await expect(detail.getByTestId("mode-badge").filter({ hasText: "제안" })).toBeVisible();
  await expect(detail.getByTestId("step-preview")).toContainText("견적 미팅");
  await shot(page, "05-approval-suggestion");
  await detail.getByTestId("approval-actions").getByRole("button", { name: "승인" }).click();
  await expect(detail.getByTestId("run-status").first()).toHaveAttribute(
    "data-status",
    "completed",
    { timeout: 30_000 },
  );
});

test("웹훅: 규칙별 URL과 시크릿(1회 표시), 틀린 시크릿은 404, HMAC 서명 (T12.5)", async ({
  baseURL,
}) => {
  await reauth(page);
  const rule = await api<Rule>(page, "POST", "/api/automation/rules", {
    name: `웹훅 할 일 ${RUN}`,
    trigger: { type: "automation.webhook", config: { auth: "secret" } },
    steps: [
      {
        id: "notify",
        action: "automation.notify",
        input: { title: "웹훅: {{trigger.webhook.body.title}}" },
      },
    ],
  });
  await closeWindows(page);
  await openApp(page, "automation");
  const w = win(page, "automation");
  await w
    .getByTestId("rule-item")
    .filter({ hasText: `웹훅 할 일 ${RUN}` })
    .click();
  const box = w.getByTestId("webhook-box");
  await box.getByRole("button", { name: /시크릿 발급/ }).click();
  await reauthIfNeeded(page);
  const secret = (await box.getByTestId("webhook-secret").textContent()) ?? "";
  expect(secret).toMatch(/^whsec_/);
  await shot(page, "06-webhook-secret");

  const outside = await request.newContext({ baseURL: baseURL ?? "http://localhost:8080" });
  const bad = await outside.post(`/api/hooks/${rule.id}`, {
    headers: { "x-desk-webhook-secret": "nope" },
    data: { title: "x" },
  });
  expect(bad.status()).toBe(404);
  const ok = await outside.post(`/api/hooks/${rule.id}`, {
    headers: { "x-desk-webhook-secret": secret },
    data: { title: `빌드 완료 ${RUN}` },
  });
  expect(ok.status()).toBe(202);
  await expect
    .poll(
      async () => {
        const n = await api<{ items: Array<{ title: string }> }>(
          page,
          "GET",
          "/api/notifications?limit=20",
        );
        return n.items.some((x) => x.title === `웹훅: 빌드 완료 ${RUN}`);
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  // HMAC 방식으로 바꾸고 서명해서 보낸다
  await api(page, "PUT", `/api/automation/rules/${rule.id}`, {
    name: `웹훅 할 일 ${RUN}`,
    trigger: { type: "automation.webhook", config: { auth: "hmac" } },
    steps: [
      {
        id: "notify",
        action: "automation.notify",
        input: { title: "서명: {{trigger.webhook.body.title}}" },
      },
    ],
  });
  await reauth(page);
  const hs = (
    await api<{ secret: string }>(page, "POST", `/api/automation/rules/${rule.id}/webhook-secret`)
  ).secret;
  const body = JSON.stringify({ title: `서명됨 ${RUN}` });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", hs).update(`${ts}.${body}`).digest("hex");
  const signed = await outside.post(`/api/hooks/${rule.id}`, {
    headers: {
      "content-type": "application/json",
      "x-desk-timestamp": ts,
      "x-desk-signature": `sha256=${sig}`,
    },
    data: body,
  });
  expect(signed.status()).toBe(202);
  const unsigned = await outside.post(`/api/hooks/${rule.id}`, {
    headers: { "x-desk-webhook-secret": hs },
    data: body,
  });
  expect(unsigned.status()).toBe(404);
  await outside.dispose();
});

test("실행 기록과 대시보드 '자동화 최근 실행' 위젯, 전체 일시정지 (T12.10, T12.19)", async () => {
  await closeWindows(page);
  await expect(
    page.locator('[data-widget="automation.recent"]').getByTestId("run-status").first(),
  ).toBeVisible();
  await shot(page, "07-dashboard-automation");
  await openApp(page, "automation", { tab: "runs" });
  const w = win(page, "automation");
  await expect(w.getByTestId("run-item").first()).toBeVisible();
  await w.getByTestId("pause-switch").getByRole("switch").click();
  await expect(w.getByText("모든 자동화가 멈춰 있습니다")).toBeVisible();
  await shot(page, "08-runs-paused");
  await w.getByTestId("pause-switch").getByRole("switch").click();
  await expect(w.getByText("모든 자동화가 멈춰 있습니다")).toHaveCount(0);
});
