import { expect, test, type Locator, type Page } from "@playwright/test";

// 7단계 완료 기준 (TASK/SPEC 9절): 재인증 후 터미널, 컨테이너 상태 확인, terminal에서 실행되는 stdio MCP 도구 호출.
// + 스포트라이트 `!`, 에이전트 터미널 도구(destructive), 스킬 scripts/ 실행, 로그 tail.
// phase1~6 spec이 끝난 인스턴스를 전제로 한다 (LLM은 e2e/mock-llm, stdio MCP는 e2e/mock-mcp-stdio).
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-7/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const FILES = "/api/modules/files";
const SKILL_DIR = "/.agent/skills/hello-script";

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let page: Page;

async function shot(p: Page, name: string) {
  if (SHOTS) await p.screenshot({ path: `docs/screenshots/phase-7/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const win = (p: Page, app: string): Locator => p.locator(`[data-testid=window][data-app="${app}"]`);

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
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  while ((await close.count()) > 0) await close.first().click();
}

async function openApp(p: Page, appId: string, params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString();
  await p.goto(`/app/${appId}${qs === "" ? "" : `?${qs}`}`);
  await expect(win(p, appId).first()).toBeVisible();
}

async function ask(p: Page, text: string): Promise<Locator> {
  const w = win(p, "agent");
  await w.getByRole("tab", { name: "대화" }).click();
  await w.getByRole("button", { name: "새 대화" }).click();
  await w.getByLabel("에이전트에게 요청").fill(text);
  await w.getByRole("button", { name: "시작" }).click();
  const chat = w.getByTestId("agent-chat");
  await expect(chat).toBeVisible();
  return chat;
}

async function upload(p: Page, dir: string, name: string, text: string) {
  const data = Buffer.from(text);
  const s = await p.request.post(`${FILES}/uploads`, {
    headers: origin(p),
    data: { dir, name, size: data.length, conflict: "overwrite" },
  });
  expect(s.status(), await s.text()).toBe(200);
  const { id } = (await s.json()) as { id: string };
  expect(
    (await p.request.put(`${FILES}/uploads/${id}?offset=0`, { headers: origin(p), data })).status(),
  ).toBe(200);
  expect(
    (await p.request.post(`${FILES}/uploads/${id}/complete`, { headers: origin(p) })).status(),
  ).toBe(200);
}

/** 터미널 창에 한 줄 입력 */
async function typeLine(p: Page, w: Locator, line: string) {
  await w.getByTestId("terminal-screen").click();
  await p.keyboard.type(line);
  await p.keyboard.press("Enter");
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
  await page.waitForTimeout(800);
  await closeWindows(page);
  // 다시 돌릴 때를 위해 이 spec이 만든 MCP 서버/스킬을 지운다
  const mcp = (await (await page.request.get("/api/agent/mcp")).json()) as {
    items: Array<{ id: string; slug: string }>;
  };
  for (const s of mcp.items.filter((x) => x.slug === "local"))
    await page.request.delete(`/api/agent/mcp/${s.id}`, { headers: origin(page) });
  await page.request.post(`${FILES}/delete`, {
    headers: origin(page),
    data: { paths: [SKILL_DIR] },
  });
});
test.afterAll(async () => {
  await page.close();
});

test("터미널: 본인 확인 후 셸을 열고 명령을 실행한다. 호스트 Docker 소켓은 없다 (T7.1~T7.6)", async () => {
  await openApp(page, "terminal");
  await reauthIfNeeded(page);
  const w = win(page, "terminal");
  await expect(w.getByTestId("terminal")).toHaveAttribute("data-state", "open", {
    timeout: 20_000,
  });
  await typeLine(page, w, 'echo "answer=$((6*7))" && whoami && git --version && node --version');
  const screen = w.getByTestId("terminal-screen");
  await expect(screen).toContainText("answer=42");
  await expect(screen).toContainText("desk");
  await expect(screen).toContainText("git version");
  await typeLine(page, w, "ls /var/run/docker.sock; id -u; touch /etc/x 2>&1 | head -1");
  await expect(screen).toContainText("No such file or directory");
  await expect(screen).toContainText("Read-only file system");
  await shot(page, "01-terminal");
  // 감사 로그: 세션 시작
  const audit = (await (
    await page.request.get("/api/audit?limit=50&action=terminal.session.start")
  ).json()) as {
    items: unknown[];
  };
  expect(audit.items.length).toBeGreaterThan(0);
});

test("스포트라이트 !: 확인 후 터미널에서 한 줄 명령을 실행한다 (T7.7)", async () => {
  await page.goto("/");
  await expect(page.getByTestId("desktop")).toBeVisible();
  await closeWindows(page);
  await page.getByTestId("spotlight-button").click();
  await page
    .getByTestId("spotlight")
    .getByLabel("스포트라이트 검색")
    .fill("!echo spotlight-$((40+2))");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "실행" }).click();
  await reauthIfNeeded(page);
  const w = win(page, "terminal");
  await expect(w.getByTestId("terminal-screen")).toContainText("spotlight-42", { timeout: 20_000 });
  const audit = (await (
    await page.request.get("/api/audit?limit=50&action=terminal.run")
  ).json()) as {
    items: Array<{ target: string | null }>;
  };
  expect(audit.items.some((a) => a.target === "echo spotlight-$((40+2))")).toBe(true);
});

test("에이전트 터미널 도구: destructive라 승인 + 본인 확인 후에만 실행된다 (T7.7)", async () => {
  await closeWindows(page);
  await openApp(page, "agent");
  const chat = await ask(page, "터미널에서 시스템 정보 확인해 줘");
  await expect(chat).toHaveAttribute("data-status", "waiting_approval", { timeout: 60_000 });
  const card = chat.getByTestId("approval-card").last();
  await expect(card).toContainText("터미널 명령 실행");
  await expect(card).toContainText("uname -s");
  await expect(card.getByRole("button", { name: "승인 (본인 확인)" })).toBeVisible();
  await shot(page, "02-agent-terminal-approval");
  await card.getByRole("button", { name: "승인 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(chat).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
  const answer = chat.getByTestId("msg-assistant").last();
  await expect(answer).toContainText("Linux");
  await expect(answer).toContainText("home=/home/desk");
});

test("스킬 scripts/: run_skill_script로만, 승인 카드에 스크립트 해시 (T7.14)", async () => {
  await page.request.post(`${FILES}/mkdir`, {
    headers: origin(page),
    data: { dir: SKILL_DIR, name: "scripts", parents: true },
  });
  await upload(
    page,
    SKILL_DIR,
    "SKILL.md",
    "---\nname: hello-script\ndescription: 인사하는 파이썬 스크립트가 든 테스트 스킬\n---\n# hello-script\n\n`scripts/hello.py <이름>`을 run_skill_script로 실행한다.\n",
  );
  await upload(
    page,
    `${SKILL_DIR}/scripts`,
    "hello.py",
    'import sys, platform\nprint(f"hello {sys.argv[1]} from python {platform.python_version()}")\n',
  );
  // 사용자 스킬은 기본 꺼짐 → 켠다
  await expect
    .poll(async () => (await page.request.get("/api/agent/skills/hello-script")).status(), {
      timeout: 15_000,
    })
    .toBe(200);
  const on = await page.request.put("/api/agent/skills/hello-script/enabled", {
    headers: origin(page),
    data: { enabled: true },
  });
  expect(on.ok()).toBe(true);
  await openApp(page, "agent");
  const chat = await ask(page, "/hello-script 스킬 스크립트 실행해 줘");
  await expect(chat).toHaveAttribute("data-status", "waiting_approval", { timeout: 60_000 });
  const card = chat.getByTestId("approval-card").last();
  await expect(card).toContainText("스킬 스크립트 실행");
  await expect(card).toContainText("scripts/hello.py");
  await expect(card).toContainText("스크립트 SHA-256");
  await shot(page, "03-skill-script-approval");
  await card.getByRole("button", { name: "승인 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(chat).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
  await expect(chat.getByTestId("msg-assistant").last()).toContainText(
    "hello 데스크 from python 3",
  );
});

test("stdio MCP: terminal 컨테이너에서 실행, 환경변수 시크릿 주입, 호출은 승인 + 본인 확인 (T7.13)", async () => {
  await openApp(page, "agent", { tab: "mcp" });
  const panel = win(page, "agent").getByTestId("mcp-panel");
  await panel.getByRole("button", { name: "서버 추가" }).click();
  await panel.getByLabel("이름", { exact: true }).fill("로컬 stdio");
  await panel.getByLabel("slug (도구 이름용)").fill("local");
  await panel.locator("#mcp-transport").click();
  await page.getByRole("option", { name: "stdio (터미널 컨테이너에서 실행)" }).click();
  await panel.getByLabel("명령").fill("node");
  await panel.getByLabel("인자 (한 줄에 하나)").fill("/opt/e2e-mcp/server.mjs");
  await panel.getByLabel("환경변수 이름 (선택)").fill("MOCK_STDIO_SECRET");
  await panel.getByLabel("환경변수 값").fill("stdio-e2e-secret");
  await panel.getByRole("button", { name: "추가 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  const server = panel.getByTestId("mcp-server").filter({ hasText: "로컬 stdio" });
  await expect(server).toContainText("도구 승인 필요", { timeout: 30_000 });
  await expect(server).toContainText("greet");
  await expect(server).toContainText("stdio: node /opt/e2e-mcp/server.mjs");
  await server.getByRole("button", { name: "도구 목록 승인 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(server.getByTestId("mcp-tool").filter({ hasText: "greet" })).toBeVisible();
  await shot(page, "04-stdio-mcp-server");
  // 환경변수 값은 응답에 없다
  const list = await (await page.request.get("/api/agent/mcp")).text();
  expect(list).not.toContain("stdio-e2e-secret");

  const chat = await ask(page, "stdio MCP로 인사해 줘");
  await expect(chat).toHaveAttribute("data-status", "waiting_approval", { timeout: 60_000 });
  const card = chat.getByTestId("approval-card").last();
  await expect(card).toContainText("mcp__local__greet");
  await card.getByRole("button", { name: "승인 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(chat).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
  await expect(chat.getByTestId("msg-assistant").last()).toContainText(
    "stdio greet: 안녕 데스크 (user=desk, secret=set)",
  );
});

test("monitor: 호스트/디스크/LLM 비용/백업/모듈 상태, 컨테이너 상태와 로그 tail (T7.8~T7.12)", async () => {
  await openApp(page, "monitor");
  const w = win(page, "monitor");
  await expect(w.getByTestId("monitor-overview")).toBeVisible({ timeout: 20_000 });
  await expect(w.getByTestId("monitor-host")).toContainText("CPU");
  await expect(w.getByTestId("monitor-disk")).toContainText("파일");
  await expect(w.getByTestId("monitor-docker")).toContainText("실행 중");
  await expect(w.getByTestId("monitor-llm")).toContainText("$");
  await expect(w.getByTestId("monitor-backup")).toContainText("미구성");
  await expect(w.getByTestId("module-health").filter({ hasText: "terminal" })).toContainText(
    "정상",
  );
  await shot(page, "05-monitor-overview");

  await w.getByRole("tab", { name: "컨테이너" }).click();
  for (const s of ["gateway", "postgres", "terminal", "docker-proxy", "docrunner"])
    await expect(w.locator(`[data-testid=container-row][data-service="${s}"]`)).toContainText(
      "running",
      {
        timeout: 20_000,
      },
    );
  await expect(w.locator('[data-testid=container-row][data-service="gateway"]')).toContainText(
    "healthy",
  );
  await expect(w.locator('[data-testid=container-row][data-service="gateway"]')).toContainText("%");
  await shot(page, "06-monitor-containers");
  await w.getByRole("button", { name: "gateway 로그" }).click();
  await reauthIfNeeded(page);
  const logs = w.getByTestId("container-logs");
  await expect(logs).toBeVisible();
  await expect(logs).toContainText("gateway listening");
  await logs.locator("pre").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await shot(page, "07-monitor-logs");
});
