import { expect, test, type Locator, type Page } from "@playwright/test";

// 14단계 (TASK): 전체 백업(restic, S3 호환 저장소), 스냅샷 탐색/일부 복원, 단일 아카이브 내보내기, 위젯/모니터 상태,
// 업그레이드 안내. 빈 서버로의 아카이브 복원과 실패한 업그레이드 롤백은 scripts/recovery-test.sh, scripts/upgrade-rollback-test.sh.
// S3 저장소는 compose.e2e.yaml의 mock-s3(Versity S3 Gateway)다 (Q6: S3 호환 클라우드).
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-14/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const BACKUP_PASSWORD = "cherry blossom backup key 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const RUN = Date.now().toString(36).slice(-5);
const DIR = `/백업시험-${RUN}`;

test.describe.configure({ mode: "serial", timeout: 240_000 });
test.use({ viewport: { width: 1440, height: 900 } });
test.setTimeout(240_000);

let page: Page;

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  await p.waitForTimeout(500);
  await p.screenshot({ path: `docs/screenshots/phase-14/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const win = (p: Page, app: string): Locator => p.locator(`[data-testid=window][data-app="${app}"]`);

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

async function reauthIfNeeded(p: Page) {
  const input = p.locator("#reauth-password");
  try {
    await input.waitFor({ state: "visible", timeout: 2500 });
  } catch {
    return;
  }
  await input.fill(PASSWORD);
  await p.getByRole("button", { name: "확인", exact: true }).click();
}

async function closeWindows(p: Page) {
  await p.goto("/");
  await expect(p.getByTestId("desktop")).toBeVisible();
  await p.waitForTimeout(600);
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  for (let i = 0; i < 10 && (await close.count()) > 0; i++)
    await close.first().dispatchEvent("click");
  await expect(p.getByTestId("window")).toHaveCount(0);
}

async function dashboard(p: Page, enabled: boolean) {
  const device = await p.evaluate(() => localStorage.getItem("desk.deviceId") ?? "");
  await api(
    p,
    "PUT",
    "/api/settings/dashboard",
    { values: { enabled, layout: null } },
    { "x-desk-device": device },
  );
}

async function openBackup(p: Page, tab?: string) {
  await p.goto(`/app/backup${tab === undefined ? "" : `?tab=${tab}`}`);
  await expect(win(p, "backup")).toBeVisible();
}

interface Run {
  id: string;
  kind: string;
  status: string;
  message: string | null;
  snapshotId: string | null;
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
  // 다시 돌려도 같은 상태: 지난 실행의 저장소를 지운다 (로그인 직후라 재인증이 유효하다)
  for (const t of (await api<{ items: Array<{ id: string }> }>(page, "GET", "/api/backup/targets"))
    .items)
    await api(page, "DELETE", `/api/backup/targets/${t.id}`);
  await api(page, "POST", "/api/modules/files/mkdir", { dir: "/", name: DIR.slice(1) });
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "계획.md",
    content: "# 2026 계획\n벚꽃 구경",
  });
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "메모 [1].txt",
    content: "괄호 이름",
  });
  // 바탕화면 위젯(모니터, 폰 연결)의 느린 요청이 브라우저 연결 수(6개)를 채우지 않게 위젯 확인 전까지 끈다
  await dashboard(page, false);
  await closeWindows(page);
});

test.afterAll(async () => {
  await page.close();
});

test("백업 암호: 서버 밖 보관 확인 없이는 저장할 수 없다 (T14.3)", async () => {
  await openBackup(page);
  const w = win(page, "backup");
  await expect(w.getByTestId("backup-overview")).toBeVisible();
  await w.getByTestId("backup-password-open").click();
  const d = page.getByTestId("backup-password-dialog");
  await d.getByLabel("암호 (12자 이상)").fill(BACKUP_PASSWORD);
  await d.getByLabel("한 번 더").fill(BACKUP_PASSWORD);
  await expect(d.getByTestId("backup-password-save")).toBeDisabled();
  await d.getByTestId("backup-password-stored").click();
  await shot(page, "01-password-dialog");
  await d.getByTestId("backup-password-save").click();
  await reauthIfNeeded(page);
  await expect(d).toHaveCount(0);
  await expect(w.getByTestId("backup-password-state")).toHaveText("설정됨", { timeout: 30_000 });
});

test("S3 호환 저장소 등록(재인증, 자격증명은 다시 보여 주지 않음)과 연결 확인 (T14.3)", async () => {
  const w = win(page, "backup");
  await w.getByTestId("backup-tab-targets").click();
  await w.getByTestId("backup-target-add").click();
  const d = page.getByTestId("backup-target-dialog");
  await d.getByTestId("target-name").fill("S3 (mock)");
  await d.getByTestId("target-endpoint").fill("http://mock-s3:7070");
  await d.getByTestId("target-bucket").fill("desk-backup");
  await d.getByTestId("target-prefix").fill(`e2e-${RUN}`);
  await d.getByTestId("target-region").fill("us-east-1");
  await d.getByTestId("target-access-key").fill("e2e-access-key");
  await d.getByTestId("target-secret-key").fill("e2e-secret-key-0123456789");
  await shot(page, "02-target-dialog");
  await d.getByTestId("target-save").click();
  await reauthIfNeeded(page);
  await expect(d).toHaveCount(0);
  const card = w.getByTestId("backup-target").filter({ hasText: "S3 (mock)" });
  await expect(card).toBeVisible();
  await card.getByTestId("backup-target-test").click();
  // 바탕화면 위젯 요청과 함께 HTTP/1.1 연결 수 제한(6개)에 걸릴 수 있어 넉넉히 기다린다
  await expect(card).toContainText("새 저장소", { timeout: 30_000 });
  const targets = await api<{ items: unknown[] }>(page, "GET", "/api/backup/targets");
  expect(JSON.stringify(targets)).not.toContain("e2e-secret-key-0123456789");
  await shot(page, "03-targets");
});

test("지금 백업 → 성공 기록, 모니터/대시보드 위젯이 '정상' (T14.4~T14.6)", async () => {
  const w = win(page, "backup");
  await w.getByTestId("backup-tab-overview").click();
  const before = (await api<{ items: Run[] }>(page, "GET", "/api/backup/runs")).items.map(
    (r) => r.id,
  );
  await w.getByTestId("backup-now").click();
  const latest = async () =>
    (await api<{ items: Run[] }>(page, "GET", "/api/backup/runs")).items.find(
      (r) => r.kind === "backup" && !before.includes(r.id),
    );
  await expect.poll(async () => (await latest())?.status, { timeout: 120_000 }).toBe("ok");
  const backup = await latest();
  await expect(w.getByTestId("backup-last")).toContainText(backup?.snapshotId?.slice(0, 8) ?? "?", {
    timeout: 20_000,
  });
  await expect(w.getByTestId("backup-last")).toContainText("성공");
  await shot(page, "04-backup-done");
  await expect
    .poll(
      async () =>
        (await api<{ items: Run[] }>(page, "GET", "/api/backup/runs")).items.some(
          (r) => r.kind === "forget" && r.status === "ok",
        ),
      { timeout: 60_000 },
    )
    .toBe(true);

  const overview = await api<{ backup: { status: string; configured: boolean } }>(
    page,
    "GET",
    "/api/monitor/overview",
  );
  expect(overview.backup).toMatchObject({ status: "ok", configured: true });
  await dashboard(page, true);
  await closeWindows(page);
  await expect(page.getByTestId("backup-widget")).toContainText("정상", { timeout: 30_000 });
  await shot(page, "05-dashboard-widget");
  await dashboard(page, false);
  await closeWindows(page);
});

test("스냅샷 탐색 → 일부 복원은 /Restored/<날짜>/로 꺼내고 지금 파일은 그대로 (T14.7)", async () => {
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "백업 뒤.md",
    content: "나중 파일",
  });
  await openBackup(page, "snapshots");
  const w = win(page, "backup");
  await w.getByTestId("snapshot-item").first().click();
  const browser = w.getByTestId("snapshot-browser");
  await browser
    .getByTestId("snapshot-entry")
    .filter({ hasText: DIR.slice(1) })
    .getByRole("button")
    .click();
  const entries = browser.getByTestId("snapshot-entry");
  await expect(entries).toHaveCount(2, { timeout: 30_000 });
  await expect(entries.filter({ hasText: "백업 뒤.md" })).toHaveCount(0);
  await entries.filter({ hasText: "계획.md" }).getByRole("checkbox").click();
  await entries.filter({ hasText: "메모 [1].txt" }).getByRole("checkbox").click();
  await shot(page, "06-snapshot-browser");
  await browser.getByTestId("restore-selected").click();
  await shot(page, "07-restore-dialog");
  await page.getByTestId("restore-confirm").click();
  await reauthIfNeeded(page);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  await expect
    .poll(
      async () => {
        const r = await page.request.get(
          `/api/modules/files/raw?path=${encodeURIComponent(`/Restored/${date}${DIR}/계획.md`)}`,
        );
        return r.ok() ? await r.text() : null;
      },
      { timeout: 60_000 },
    )
    .toBe("# 2026 계획\n벚꽃 구경");
  const bracket = await page.request.get(
    `/api/modules/files/raw?path=${encodeURIComponent(`/Restored/${date}${DIR}/메모 [1].txt`)}`,
  );
  expect(await bracket.text()).toBe("괄호 이름");
  const now = await page.request.get(
    `/api/modules/files/raw?path=${encodeURIComponent(`${DIR}/백업 뒤.md`)}`,
  );
  expect(await now.text()).toBe("나중 파일");
});

test("단일 아카이브 내보내기 → 기록에서 내려받기 (tar, 매니페스트 포함) (T14.9)", async () => {
  const w = win(page, "backup");
  await w.getByTestId("backup-tab-snapshots").click();
  await w.getByTestId("snapshot-item").first().click();
  await w.getByTestId("export-open").click();
  await shot(page, "08-export-dialog");
  await page.getByTestId("export-confirm").click();
  await reauthIfNeeded(page);
  await w.getByTestId("backup-tab-runs").click();
  const link = w.getByTestId("backup-download").first();
  await expect(link).toBeVisible({ timeout: 120_000 });
  await shot(page, "09-runs-download");
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^desk-backup-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\.tar$/);
  const path = await download.path();
  const { readFileSync } = await import("node:fs");
  const head = readFileSync(path).subarray(0, 512).toString("latin1");
  // ustar 첫 항목은 평문 매니페스트
  expect(head.startsWith("desk-archive.json")).toBe(true);
  const body = readFileSync(path).toString("latin1");
  expect(body).toContain('"app": "desk-station"');
  expect(body).not.toContain("벚꽃 구경");
});

test("전체 복원: 복원 전 자동 백업 → 유지보수 화면 → 다시 시작, 그 뒤 만든 파일은 사라진다 (T14.8)", async () => {
  // 이 단계의 마지막 테스트다: 서버가 다시 시작하고 DB가 백업 시점으로 돌아간다
  const runsBefore = (await api<{ items: Run[] }>(page, "GET", "/api/backup/runs")).items.map(
    (r) => r.id,
  );
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "복원하면 사라짐.md",
    content: "x",
  });
  await openBackup(page, "snapshots");
  const w = win(page, "backup");
  // 가장 최근 스냅샷 = 위 "지금 백업" 테스트에서 만든 것
  await w.getByTestId("snapshot-item").first().click();
  await w.getByTestId("full-restore-open").click();
  const d = page.getByTestId("full-restore-dialog");
  await expect(d.getByTestId("full-restore-confirm")).toBeDisabled();
  await d.getByTestId("full-restore-text").fill("복원");
  await shot(page, "16-full-restore-dialog");
  await d.getByTestId("full-restore-confirm").click();
  await reauthIfNeeded(page);
  await expect(page).toHaveURL(/\/maintenance$/, { timeout: 30_000 });
  await expect(page.getByTestId("maintenance-page")).toBeVisible();
  await shot(page, "17-maintenance");
  // 다시 시작한 뒤: 복원한 세션이 살아 있으면 바탕화면, 아니면 로그인
  await page.waitForURL((u) => !u.pathname.startsWith("/maintenance"), { timeout: 180_000 });
  await page.goto("/");
  const login = page.getByRole("button", { name: "패스워드로 로그인" });
  await expect(page.getByTestId("desktop").or(login)).toBeVisible({ timeout: 30_000 });
  if (await login.isVisible()) {
    await page.getByLabel("패스워드").fill(PASSWORD);
    await login.click();
  }
  await expect(page.getByTestId("desktop")).toBeVisible({ timeout: 30_000 });
  const gone = await page.request.get(
    `/api/modules/files/raw?path=${encodeURIComponent(`${DIR}/복원하면 사라짐.md`)}`,
  );
  expect(gone.status()).toBe(404);
  const kept = await page.request.get(
    `/api/modules/files/raw?path=${encodeURIComponent(`${DIR}/계획.md`)}`,
  );
  expect(await kept.text()).toBe("# 2026 계획\n벚꽃 구경");
  // 복원 전 자동 백업 스냅샷이 저장소에 남았다 (DB 기록은 백업 시점으로 돌아갔다)
  const targets = await api<{ items: Array<{ id: string }> }>(page, "GET", "/api/backup/targets");
  const snaps = await api<{ items: Array<{ tags: string[] }> }>(
    page,
    "GET",
    `/api/backup/targets/${targets.items[0]?.id}/snapshots`,
  );
  expect(snaps.items.some((s) => s.tags.includes("pre-restore"))).toBe(true);
  expect(runsBefore.length).toBeGreaterThan(0);
});

test("업그레이드 탭: 버전, 새 버전 확인(기본 꺼짐), 호스트 스크립트 안내 (T14.14, T14.15)", async () => {
  await openBackup(page, "upgrade");
  const w = win(page, "backup");
  await expect(w.getByTestId("backup-upgrade")).toContainText("버전 0.16.0");
  await expect(w.getByTestId("update-check-switch")).not.toBeChecked();
  await expect(w.getByTestId("upgrade-command")).toContainText("./scripts/upgrade.sh");
  await shot(page, "10-upgrade");
  await w.getByTestId("backup-tab-settings").click();
  await expect(w.getByTestId("backup-schedule")).toHaveValue("30 3 * * *");
  await shot(page, "11-settings");
});
