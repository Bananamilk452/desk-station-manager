import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// 10단계 완료 기준 (TASK): 할 일의 오늘/예정/전체/칸반 보기, 반복, 마감 알림이 동작한다.
// 메일에서 할 일을 추출해 적용하고, 같은 입력은 캐시에서 나오며, AI 금지 폴더는 거부된다.
// phase1~9 spec이 끝난 인스턴스를 전제로 한다(메일 계정은 phase4, LLM provider는 phase6). LLM은 가짜(e2e/mock-llm)다.
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-10/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const MOCK_GOOGLE = process.env["E2E_MOCK_GOOGLE"] ?? "http://localhost:9090";
const ALICE = "alice@desk.test";
const TASKS = "/api/modules/tasks";

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let page: Page;

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  // 닫히는 메뉴와 드롭 애니메이션이 끝난 뒤에 찍는다
  await expect(p.getByRole("menu")).toHaveCount(0);
  await p.waitForTimeout(400);
  await p.screenshot({ path: `docs/screenshots/phase-10/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const win = (p: Page, app: string): Locator => p.locator(`[data-testid=window][data-app="${app}"]`);

async function api<T>(
  p: Page,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  data?: unknown,
): Promise<T> {
  const res = await p.request.fetch(path, {
    method,
    headers: origin(p),
    ...(data === undefined ? {} : { data }),
  });
  expect(res.ok(), `${method} ${path} → ${res.status()} ${await res.text()}`).toBe(true);
  const text = await res.text();
  return (text === "" ? {} : JSON.parse(text)) as T;
}

async function reauthIfNeeded(p: Page) {
  const input = p.locator("#reauth-password");
  try {
    await input.waitFor({ state: "visible", timeout: 2000 });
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
  // 창이 겹치면 아래 창의 닫기 버튼이 가려지므로 클릭 이벤트를 직접 보낸다
  for (let i = 0; i < 10 && (await close.count()) > 0; i++)
    await close.first().dispatchEvent("click");
  await expect(p.getByTestId("window")).toHaveCount(0);
  // 창 배치 저장(디바운스)이 끝나야 다음 페이지에서 닫은 창이 되살아나지 않는다
  await p.waitForTimeout(1500);
}

async function openApp(p: Page, appId: string, params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString();
  await p.goto(`/app/${appId}${qs === "" ? "" : `?${qs}`}`);
  await expect(win(p, appId)).toBeVisible();
}

/** ✨ AI 메뉴를 연다. 앞 메뉴가 닫히는 애니메이션이 끝난 뒤에 누른다 */
async function openAiMenu(p: Page, w: Locator) {
  await expect(p.getByRole("menu")).toHaveCount(0);
  await w.getByTestId("ai-menu").click();
  await expect(p.locator("[role=menu][data-state=open]")).toBeVisible();
}

interface Task {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
  dueTime: string | null;
  tags: string[];
  projectId: string | null;
  priority: number;
  rrule: string | null;
  linkCount: number;
}

async function allTasks(p: Page): Promise<Task[]> {
  const out: Task[] = [];
  for (const view of ["all", "done", "today", "upcoming"]) {
    const r = await api<{ items: Task[] }>(p, "GET", `${TASKS}/tasks?view=${view}&limit=1000`);
    for (const t of r.items) if (!out.some((x) => x.id === t.id)) out.push(t);
  }
  return out;
}

/** 소유자 시간대(Asia/Seoul) 날짜 */
function kstDate(offsetDays = 0, base = Date.now()): string {
  return new Date(base + 9 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** LLM provider가 없으면 가짜 LLM으로 만든다 (phase6를 건너뛴 인스턴스 대비) */
async function ensureLlm(p: Page) {
  const ov = await api<{
    providers: Array<{ id: string; config: Record<string, string>; models: Array<{ id: string }> }>;
    settings: { defaults: Record<string, string> };
  }>(p, "GET", "/api/llm");
  const ready = ov.providers.some((x) => (x.config["baseURL"] ?? "").includes("mock-llm"));
  if (ready && ov.settings.defaults["agent"] !== undefined) return;
  const { id } = await api<{ id: string }>(p, "POST", "/api/llm/providers", {
    providerId: "openai-compatible",
    label: "로컬 LLM",
    values: { baseURL: "http://mock-llm:9100/v1", apiKey: "mock-key-0123456789" },
  });
  await api(p, "POST", `/api/llm/providers/${id}/models`, { models: [{ modelId: "mock-fast" }] });
  const after = await api<{ providers: Array<{ id: string; models: Array<{ id: string }> }> }>(
    p,
    "GET",
    "/api/llm",
  );
  const model = after.providers.find((x) => x.id === id)?.models[0]?.id;
  await api(p, "PUT", "/api/llm/settings", {
    defaults: { agent: model, fast: model },
    monthlyBudget: null,
    blockOnBudget: false,
  });
}

/** 메일 계정이 없으면 테스트 메일 서버(GreenMail) IMAP 계정을 만든다 (phase4를 건너뛴 인스턴스 대비) */
async function ensureMailAccount(p: Page) {
  const accounts = await api<{ items: Array<{ kind: string; identity: string | null }> }>(
    p,
    "GET",
    "/api/accounts",
  );
  if (accounts.items.some((a) => a.kind === "imap" && a.identity === ALICE)) return;
  await api(p, "POST", "/api/accounts", {
    kind: "imap",
    label: "회사 메일",
    config: {
      username: ALICE,
      imap: { host: "greenmail", port: 3143, security: "none" },
      smtp: { host: "greenmail", port: 3025, security: "none" },
    },
    password: "app-password-1234",
  });
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

async function seedMail(req: APIRequestContext, subject: string, text: string) {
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
  const res = await req.post(`${MOCK_GOOGLE}/__test/mail/seed`, {
    data: { user: ALICE, raw, folder: "INBOX" },
  });
  expect(res.ok()).toBe(true);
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
  // 다시 돌릴 때를 위해 할 일/프로젝트/AI 금지/캐시를 비운다 (로그인 직후라 재인증이 유효하다)
  for (const t of await allTasks(page))
    await page.request.delete(`${TASKS}/tasks/${t.id}?confirm=1`, { headers: origin(page) });
  const projects = await api<{ items: Array<{ id: string }> }>(page, "GET", `${TASKS}/projects`);
  for (const p of projects.items)
    await page.request.delete(`${TASKS}/projects/${p.id}`, { headers: origin(page) });
  const policies = await api<{ items: Array<{ id: string }> }>(page, "GET", "/api/ai-policies");
  for (const p of policies.items)
    await page.request.delete(`/api/ai-policies/${p.id}`, { headers: origin(page) });
  await api(page, "DELETE", "/api/ai-actions/cache");
  await ensureLlm(page);
  await ensureMailAccount(page);
  await closeWindows(page);
});
test.afterAll(async () => {
  await page.close();
});

test("할 일: 빠른 추가(자연어/태그/프로젝트/우선순위), 오늘/예정/전체, 상세 편집과 하위 작업 (T10.3, T10.6, T10.8)", async () => {
  await openApp(page, "tasks", { view: "today" });
  const w = win(page, "tasks");
  await w.getByRole("button", { name: "최대화" }).click();
  const quick = w.getByLabel("빠른 추가");

  await quick.fill("분기 보고서 제출 내일 오후 3시 #업무 +분기보고 !높음");
  const preview = w.getByTestId("quick-add-preview");
  await expect(preview).toContainText("분기 보고서 제출");
  await expect(preview).toContainText("내일 15:00");
  await expect(preview).toContainText("#업무");
  await expect(preview).toContainText("분기보고 (새 프로젝트)");
  await quick.press("Enter");
  await expect(quick).toHaveValue("");

  await quick.fill("우유 사기 #집");
  await quick.press("Enter");
  await quick.fill("지난주 영수증 정리");
  await quick.press("Enter");

  // 오늘 보기에서는 날짜가 없으면 오늘 마감으로 만든다
  const rows = w.getByTestId("task-row");
  await expect(rows.filter({ hasText: "우유 사기" })).toBeVisible();
  await expect(rows.filter({ hasText: "분기 보고서 제출" })).toHaveCount(0);

  const tasks = await allTasks(page);
  const report = tasks.find((t) => t.title === "분기 보고서 제출");
  expect(report).toMatchObject({
    dueDate: kstDate(1),
    dueTime: "15:00",
    tags: ["업무"],
    priority: 3,
  });
  expect(report?.projectId).not.toBeNull();
  expect(tasks.find((t) => t.title === "우유 사기")?.dueDate).toBe(kstDate(0));

  // 지난 마감: API로 어제 마감을 하나 만든다 → 오늘 보기의 "지난 마감" 묶음
  await api(page, "POST", `${TASKS}/tasks`, { title: "어제 못 한 일", dueDate: kstDate(-1) });
  await expect(w.getByText("지난 마감")).toBeVisible();
  await expect(rows.filter({ hasText: "어제 못 한 일" })).toBeVisible();

  // 예정: 날짜별 묶음
  await w.getByTestId("tasks-view-upcoming").click();
  await expect(rows.filter({ hasText: "분기 보고서 제출" })).toBeVisible();
  await expect(w.getByTestId("task-list")).toContainText("내일");

  // 프로젝트 보기 + 상세: 하위 작업, 반복
  await w
    .getByRole("button", { name: /분기보고/ })
    .first()
    .click();
  await rows.filter({ hasText: "분기 보고서 제출" }).click();
  const detail = w.getByTestId("task-detail");
  await expect(detail.getByLabel("제목")).toHaveValue("분기 보고서 제출");
  const sub = detail.getByLabel("하위 작업 추가");
  await sub.fill("자료 모으기");
  await sub.press("Enter");
  await sub.fill("초안 쓰기");
  await sub.press("Enter");
  await expect(detail.getByRole("button", { name: "자료 모으기" })).toBeVisible();
  await expect(detail.getByRole("button", { name: "초안 쓰기" })).toBeVisible();
  await detail.getByLabel("자료 모으기 완료").click();
  await expect(rows.filter({ hasText: "분기 보고서 제출" })).toContainText("1/2");
  await shot(page, "01-tasks-project-detail");
});

test("반복: 완료하면 다음 회차를 새로 만들고 완료 기록은 남는다 (T10.4)", async () => {
  const w = win(page, "tasks");
  await w.getByTestId("tasks-view-today").click();
  await w.getByLabel("빠른 추가").fill("매주 금요일 주간 회고 #회고");
  await expect(w.getByTestId("quick-add-preview")).toContainText("매주 금요일");
  await w.getByLabel("빠른 추가").press("Enter");
  const created = (await allTasks(page)).find((t) => t.title === "주간 회고");
  expect(created?.rrule).toBe("FREQ=WEEKLY;BYDAY=FR");
  const due = created?.dueDate ?? "";

  await w.getByTestId("tasks-view-all").click();
  const row = w.getByTestId("task-row").filter({ hasText: "주간 회고" });
  await row.getByRole("checkbox").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "다음 회차를 만들었습니다" }),
  ).toBeVisible();
  const after = (await allTasks(page)).filter((t) => t.title === "주간 회고");
  expect(after.map((t) => t.status).toSorted()).toEqual(["done", "todo"]);
  const next = after.find((t) => t.status === "todo");
  const expected = new Date(`${due}T00:00:00Z`);
  expected.setUTCDate(expected.getUTCDate() + 7);
  expect(next?.dueDate).toBe(expected.toISOString().slice(0, 10));
  // 완료 보기에 기록이 남는다
  await w.getByTestId("tasks-view-done").click();
  await expect(w.getByTestId("task-row").filter({ hasText: "주간 회고" })).toBeVisible();
});

test("칸반 보드: 드래그로 상태와 순서를 바꾼다 (T10.7)", async () => {
  const w = win(page, "tasks");
  if (await w.getByTestId("task-detail").isVisible())
    await w.getByRole("button", { name: "상세 닫기" }).click();
  await w.getByTestId("tasks-view-board").click();
  const board = w.getByTestId("task-board");
  await expect(board).toBeVisible();
  const todo = board.getByTestId("board-column-todo");
  const doing = board.getByTestId("board-column-doing");
  const card = todo.getByTestId("board-card").filter({ hasText: "우유 사기" });
  await expect(card).toBeVisible();

  const from = await card.boundingBox();
  const to = await doing.boundingBox();
  if (from === null || to === null) throw new Error("no box");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 12 });
  await page.mouse.up();
  await expect(doing.getByTestId("board-card").filter({ hasText: "우유 사기" })).toBeVisible();
  await expect
    .poll(async () => (await allTasks(page)).find((t) => t.title === "우유 사기")?.status)
    .toBe("doing");
  await shot(page, "02-tasks-board");
});

test("스포트라이트 `> 할 일 …`로 빠르게 추가한다 (T10.8)", async () => {
  await closeWindows(page);
  await page.keyboard.press("Control+k");
  const spot = page.locator("[data-testid=spotlight][data-state=open]");
  await expect(spot).toBeVisible();
  await spot.getByLabel("스포트라이트 검색").fill("> 할 일 모레 오전 10시 치과 예약 #건강 !2");
  await expect(spot.getByText("할 일 추가: 치과 예약")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "할 일을 추가했습니다" }),
  ).toBeVisible();
  const t = (await allTasks(page)).find((x) => x.title === "치과 예약");
  expect(t).toMatchObject({ dueDate: kstDate(2), dueTime: "10:00", tags: ["건강"], priority: 2 });
});

test("캘린더 마감 레이어: 켜고 끄고, 누르면 할 일을 연다 (T10.9)", async () => {
  await closeWindows(page);
  // 내일 하루 보기 (월 보기는 일정이 많으면 "+N개 더보기"로 접힌다)
  await openApp(page, "calendar", { date: kstDate(1) });
  const w = win(page, "calendar");
  await w.getByRole("tab", { name: "일", exact: true }).click();
  const ev = w.locator(".desk-task-event").filter({ hasText: "분기 보고서 제출" });
  await expect(ev.first()).toBeVisible();
  await w.getByRole("tab", { name: "월", exact: true }).click();
  await shot(page, "03-calendar-task-layer");
  await w.getByRole("tab", { name: "일", exact: true }).click();
  await w.getByLabel("할 일 마감 표시").click();
  await expect(w.locator(".desk-task-event")).toHaveCount(0);
  await w.getByLabel("할 일 마감 표시").click();
  await ev.first().click();
  await expect(win(page, "tasks")).toBeVisible();
  await expect(win(page, "tasks").getByTestId("task-detail").getByLabel("제목")).toHaveValue(
    "분기 보고서 제출",
  );
});

test("마감 알림: 마감 시각에 tasks.due 알림, 알림 액션으로 내일로 미루기 (T10.10)", async () => {
  // 다음 분(20초 넘게 남은)에 마감되는 할 일
  const now = Date.now();
  const kst = new Date(now + 9 * 3600_000);
  const secondsLeft = 60 - kst.getUTCSeconds();
  const dueMs = now + (secondsLeft < 20 ? secondsLeft + 60 : secondsLeft) * 1000;
  const dueKst = new Date(dueMs + 9 * 3600_000);
  const dueTime = `${String(dueKst.getUTCHours()).padStart(2, "0")}:${String(dueKst.getUTCMinutes()).padStart(2, "0")}`;
  const t = await api<Task & { remindAt: string | null }>(page, "POST", `${TASKS}/tasks`, {
    title: "약 먹기",
    dueDate: dueKst.toISOString().slice(0, 10),
    dueTime,
    tz: "Asia/Seoul",
    reminder: 0,
  });
  expect(t.remindAt).not.toBeNull();

  await closeWindows(page);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "할 일: 약 먹기" });
  await expect(toast).toBeVisible({ timeout: 120_000 });
  await shot(page, "04-task-due-toast");
  const list = await api<{
    items: Array<{
      id: string;
      category: string;
      title: string;
      actions: Array<{ id: string }> | null;
    }>;
  }>(page, "GET", "/api/notifications?limit=20");
  const n = list.items.find((x) => x.category === "tasks.due" && x.title === "할 일: 약 먹기");
  expect(n?.actions?.map((a) => a.id)).toEqual(["complete", "snooze"]);
  // Service Worker의 알림 버튼과 같은 API
  await api(page, "POST", `/api/notifications/${n?.id}/actions/snooze`);
  await expect
    .poll(async () => (await allTasks(page)).find((x) => x.id === t.id)?.dueDate)
    .toBe(kstDate(1));
});

test("메일: 할 일로 만들기(링크), AI 추출 → 고른 항목만 할 일/일정으로, 같은 입력은 캐시 (T10.11, T10.15~T10.17, T10.19)", async () => {
  const subject = `2027 상반기 견적 요청 ${Date.now().toString(36)}`;
  await seedMail(
    page.request,
    subject,
    "안녕하세요. 2027년 상반기 견적서를 금요일까지 보내 주실 수 있을까요?\n다음 주 화요일 오후 2시에 미팅도 가능하면 좋겠습니다.",
  );
  let id = "";
  await expect
    .poll(
      async () => {
        await api(page, "POST", "/api/modules/mail/sync", {});
        const found = await api<{ items: Array<{ id: string; subject: string }> }>(
          page,
          "GET",
          `/api/modules/mail/messages?view=unified&limit=50`,
        );
        id = found.items.find((m) => m.subject === subject)?.id ?? "";
        return id;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");

  await closeWindows(page);
  await openApp(page, "mail", { message: id });
  const w = win(page, "mail");
  await expect(w.getByTestId("message-subject")).toHaveText(subject);

  // 할 일로 만들기: 빠른 추가 문법, 원본 메일과 연결
  await w.getByTestId("mail-create-task").click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("할 일 제목").fill("견적 요청 답장하기 내일 #업무");
  await expect(dlg.getByTestId("create-task-preview")).toContainText("견적 요청 답장하기");
  await dlg.getByRole("button", { name: "만들기" }).click();
  await expect(w.getByTestId("linked-tasks")).toContainText("견적 요청 답장하기");
  const linked = await api<{ items: Task[] }>(
    page,
    "GET",
    `${TASKS}/linked?kind=mail&target=${id}`,
  );
  expect(linked.items.map((t) => t.title)).toEqual(["견적 요청 답장하기"]);

  // AI 요약 (스트리밍)
  await openAiMenu(page, w);
  await page.getByRole("menuitem", { name: /요약/ }).click();
  const panel = w.getByTestId("ai-result");
  await expect(panel.getByTestId("ai-text")).toContainText("견적서를 요청했다");

  // AI 추출 → 편집 가능한 목록 → 고른 것만 만든다
  await openAiMenu(page, w);
  await page.getByRole("menuitem", { name: /할 일\/일정 추출/ }).click();
  const items = panel.getByTestId("ai-extract-item");
  await expect(items).toHaveCount(2);
  await expect(panel.getByTestId("ai-cached")).toHaveCount(0);
  await items.nth(0).getByLabel("제목").fill("견적서 회신 (상반기)");
  await shot(page, "05-mail-ai-extract");
  await panel.getByTestId("ai-extract-create").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "할 일 1개, 일정 1개" }),
  ).toBeVisible();
  await expect(w.getByTestId("linked-tasks")).toContainText("견적서 회신 (상반기)");
  const events = await api<{ items: Array<{ title: string }> }>(
    page,
    "GET",
    `/api/modules/calendar/events?from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 20 * 86_400_000).toISOString())}`,
  );
  expect(events.items.some((e) => e.title === "견적 미팅")).toBe(true);

  // 같은 입력은 캐시에서 (LLM을 다시 부르지 않는다)
  const usageBefore = await api<{ total: { calls: number } }>(
    page,
    "GET",
    "/api/llm/usage?range=day",
  );
  await openAiMenu(page, w);
  await page.getByRole("menuitem", { name: /할 일\/일정 추출/ }).click();
  await expect(panel.getByTestId("ai-cached")).toBeVisible();
  await expect(panel.getByTestId("ai-extract-item")).toHaveCount(2);
  const usageAfter = await api<{ total: { calls: number } }>(
    page,
    "GET",
    "/api/llm/usage?range=day",
  );
  expect(usageAfter.total.calls).toBe(usageBefore.total.calls);

  // 답장 초안 → 작성 창으로 (보내지 않는다)
  await openAiMenu(page, w);
  // 하위 메뉴는 포인터가 지나가며 닫힐 수 있어 항목을 직접 고른다
  await page.getByRole("menuitem", { name: "답장 초안", exact: true }).hover();
  await page.getByRole("menuitem", { name: "격식", exact: true }).hover();
  const short = page.getByRole("menuitem", { name: "짧게", exact: true });
  await expect(short).toBeVisible();
  await short.dispatchEvent("click");
  await expect(panel.getByTestId("ai-text")).toContainText("견적 요청 잘 받았습니다");
  await panel.getByTestId("ai-apply-reply").click();
  await expect(w.getByText("견적 요청 잘 받았습니다").first()).toBeVisible();
});

test("메모: 교정 diff를 확인하고 적용, 그사이 바뀌면 적용하지 않는다 (T10.20)", async () => {
  const rel = "AI 테스트/맞춤법.md";
  await page.request.post("/api/modules/files/delete", {
    headers: origin(page),
    data: { paths: ["/Notes/AI 테스트"] },
  });
  await api(page, "PUT", "/api/modules/notes/note", {
    path: rel,
    content: "# 맞춤법\n\n회의가 끝나서 정리가 됬다. 몇일 뒤에 다시 연락할께.\n",
    baseEtag: null,
  });
  await closeWindows(page);
  await openApp(page, "notes", { path: `/Notes/${rel}` });
  const w = win(page, "notes");
  await expect(w.getByTestId("note-path")).toContainText("맞춤법.md");

  await openAiMenu(page, w);
  await page.getByRole("menuitem", { name: /교정/ }).click();
  const diff = w.getByTestId("ai-diff");
  await expect(diff).toContainText("-회의가 끝나서 정리가 됬다");
  await expect(diff).toContainText("+회의가 끝나서 정리가 됐다. 며칠 뒤에 다시 연락할게.");
  await shot(page, "06-note-ai-proofread");
  await w.getByTestId("ai-apply-rewrite").click();
  await expect
    .poll(
      async () =>
        (
          await api<{ content: string }>(
            page,
            "GET",
            `/api/modules/notes/note?path=${encodeURIComponent(rel)}`,
          )
        ).content,
    )
    .toContain("정리가 됐다. 며칠 뒤에 다시 연락할게.");

  // 교정 결과를 받은 뒤 다른 곳에서 메모가 바뀌면 적용하지 않는다 (etag 충돌)
  const cur = await api<{ content: string; etag: string }>(
    page,
    "GET",
    `/api/modules/notes/note?path=${encodeURIComponent(rel)}`,
  );
  await api(page, "PUT", "/api/modules/notes/note", {
    path: rel,
    content: `${cur.content}\n추가된 줄을 써야 됬다.\n`,
    baseEtag: cur.etag,
  });
  await page.waitForTimeout(1500);
  await openAiMenu(page, w);
  await page.getByRole("menuitem", { name: /교정/ }).click();
  await expect(w.getByTestId("ai-diff")).toContainText("+추가된 줄을 써야 됐다.");
  const latest = await api<{ content: string; etag: string }>(
    page,
    "GET",
    `/api/modules/notes/note?path=${encodeURIComponent(rel)}`,
  );
  await api(page, "PUT", "/api/modules/notes/note", {
    path: rel,
    content: `${latest.content}다른 기기에서 고침\n`,
    baseEtag: latest.etag,
  });
  await w.getByTestId("ai-apply-rewrite").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "적용하지 못했습니다" }),
  ).toBeVisible();
  const final = await api<{ content: string }>(
    page,
    "GET",
    `/api/modules/notes/note?path=${encodeURIComponent(rel)}`,
  );
  expect(final.content).toContain("다른 기기에서 고침");
});

test("AI 금지 폴더: 폴더 메뉴로 막으면 AI 버튼이 숨고 서버도 거부, 설정에서 재인증 후 해제 (T10.18, T10.22)", async () => {
  await page.request.post("/api/modules/files/delete", {
    headers: origin(page),
    data: { paths: ["/Notes/AI 비밀"] },
  });
  await api(page, "PUT", "/api/modules/notes/note", {
    path: "AI 비밀/급여.md",
    content: "# 급여\n\n연봉 협상 메모\n",
    baseEtag: null,
  });
  await closeWindows(page);
  await openApp(page, "notes", { path: "/Notes/AI 비밀/급여.md" });
  const w = win(page, "notes");
  await expect(w.getByTestId("ai-menu")).toBeVisible();

  // 폴더 메뉴 → AI 처리 금지
  const folderRow = w.getByRole("treeitem").filter({ hasText: "AI 비밀" }).first();
  await folderRow.hover();
  await folderRow.getByRole("button", { name: "AI 비밀 메뉴" }).click();
  await page.getByTestId("note-folder-ai-toggle").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "AI 처리를 막았습니다" }),
  ).toBeVisible();
  await expect(w.getByTestId("ai-blocked")).toBeVisible();
  await expect(w.getByTestId("ai-menu")).toHaveCount(0);

  // 서버도 거부한다 (화면을 우회해도)
  const res = await page.request.post("/api/ai-actions/run", {
    headers: origin(page),
    data: { actionId: "summarize", target: { kind: "note", id: "/Notes/AI 비밀/급여.md" } },
  });
  expect(res.status()).toBe(403);
  expect(await res.text()).not.toContain("연봉");

  // 설정 > AI: 목록, 해제는 재인증
  await openApp(page, "settings", { tab: "ai" });
  const s = win(page, "settings");
  await expect(s.getByTestId("ai-policy-table")).toContainText("/Notes/AI 비밀");
  await shot(page, "07-settings-ai-policies");
  await s.getByRole("button", { name: "/Notes/AI 비밀 금지 풀기" }).click();
  await reauthIfNeeded(page);
  await expect(s.getByTestId("ai-policy-table")).toHaveCount(0);
  const after = await page.request.post("/api/ai-policies/check", {
    headers: origin(page),
    data: { refs: [{ kind: "note", id: "/Notes/AI 비밀/급여.md" }] },
  });
  expect(
    ((await after.json()) as { results: Array<{ allowed: boolean }> }).results[0]?.allowed,
  ).toBe(true);
});
