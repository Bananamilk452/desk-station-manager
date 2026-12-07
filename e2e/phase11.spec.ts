import { execFileSync } from "node:child_process";
import { expect, test, type Locator, type Page } from "@playwright/test";

// 11단계 완료 기준 (TASK): SMB에서 바꾼 파일과 에이전트가 쓰기 전 내용을 복원하고, 노트 diff를 본다.
// 공유 링크의 만료/횟수 제한/비밀번호/폐기가 동작한다.
// 외부(SMB) 변경은 gateway 컨테이너 안의 셸로 파일 볼륨에 직접 써서 만든다 (gateway API를 거치지 않는 쓰기 → chokidar).
// 에이전트 쓰기 직전 스냅샷은 통합 테스트(apps/gateway/src/routes/versions.integration.test.ts)가 확인한다.
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-11/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const COMPOSE = process.env["E2E_COMPOSE_FILE"] ?? "infra/compose.yaml";
// 같은 경로를 다시 쓰면 지난 실행의 히스토리가 이어지므로 실행마다 새 이름을 쓴다
const RUN = Date.now().toString(36).slice(-5);
const NOTE = `version-test-${RUN}.md`;
const NOTE_ABS = `/Notes/${NOTE}`;
const DIR = `/Phase11-${RUN}`;

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let page: Page;

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  await expect(p.getByRole("menu")).toHaveCount(0);
  await p.waitForTimeout(400);
  await p.screenshot({ path: `docs/screenshots/phase-11/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const win = (p: Page, app: string): Locator => p.locator(`[data-testid=window][data-app="${app}"]`);

async function api<T>(
  p: Page,
  method: "GET" | "POST" | "PUT" | "DELETE",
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

/** gateway API를 거치지 않는 쓰기 (SMB/터미널과 같은 외부 변경) */
function externalWrite(path: string, content: string | null) {
  const script =
    content === null ? `rm -f "/data/files${path}"` : `printf '%s' "$1" > "/data/files${path}"`;
  execFileSync(
    "docker",
    ["compose", "-f", COMPOSE, "exec", "-T", "gateway", "sh", "-c", script, "sh", content ?? ""],
    { encoding: "utf8" },
  );
}

interface Version {
  id: string;
  source: string;
  phase: string;
}

const versions = (p: Page, path: string) =>
  api<{ items: Version[]; current: { etag: string | null } }>(
    p,
    "GET",
    `/api/versions?path=${encodeURIComponent(path)}`,
  );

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
  await p.waitForTimeout(1500);
}

async function openApp(p: Page, appId: string, params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString();
  await p.goto(`/app/${appId}${qs === "" ? "" : `?${qs}`}`);
  await expect(win(p, appId)).toBeVisible();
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
  // 다시 돌려도 같은 상태에서 시작한다
  for (const l of (
    await api<{ items: Array<{ id: string; status: string }> }>(page, "GET", "/api/shares")
  ).items)
    if (l.status === "active") await api(page, "DELETE", `/api/shares/${l.id}`);
  await api(page, "POST", "/api/modules/files/mkdir", { dir: "/", name: DIR.slice(1) });
  // 저장마다 버전이 남도록 묶음 간격을 끈다 (끝나면 되돌린다)
  await api(page, "PUT", "/api/settings/versions", { values: { noteBundleMinutes: 0 } });
  await closeWindows(page);
});

test.afterAll(async () => {
  await api(page, "PUT", "/api/settings/versions", { values: { noteBundleMinutes: 10 } });
  await page.close();
});

test("메모: 웹 저장과 SMB 변경이 버전으로 남고, diff(한 줄/나란히)를 보고 복원한다 (T11.4, T11.6, T11.10)", async () => {
  const v1 = "# 회의록\n\n- 검색 기능\n- 배포 일정\n";
  const v2 = "# 회의록\n\n- 검색 기능 확정\n- 배포 일정\n- 버전 기록 추가\n";
  const r1 = await api<{ etag: string }>(page, "PUT", "/api/modules/notes/note", {
    path: NOTE,
    content: v1,
    baseEtag: null,
  });
  await api(page, "PUT", "/api/modules/notes/note", { path: NOTE, content: v2, baseEtag: r1.etag });
  // SMB에서 고친 것처럼 직접 쓴다 → 변경 감지 → 5초 디바운스 뒤 버전
  externalWrite(NOTE_ABS, "# 회의록 (SMB에서 고침)\n\n- 배포 일정\n");
  await expect
    .poll(async () => (await versions(page, NOTE_ABS)).items.map((v) => v.source), {
      timeout: 30_000,
    })
    .toContain("external");

  await openApp(page, "notes", { path: NOTE_ABS });
  const w = win(page, "notes");
  await expect(w.getByTestId("note-path")).toContainText(NOTE);
  await w.getByTestId("note-versions-toggle").click();
  const rows = w.getByTestId("note-version-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("변경 감지");
  // 가장 오래된(첫 웹 저장) 버전과 지금 내용을 비교한다
  await rows.last().click();
  const inline = w.getByTestId("note-diff-inline");
  await expect(inline).toContainText("검색 기능");
  await expect(inline).toContainText("SMB에서 고침");
  await shot(page, "01-note-versions-inline");
  await w.getByTestId("diff-side-toggle").click();
  await expect(w.getByTestId("note-diff-side")).toContainText("이 버전");
  await shot(page, "02-note-versions-side-by-side");

  await w.getByTestId("note-version-restore").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "되돌렸습니다" }),
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        (await api<{ content: string }>(page, "GET", `/api/modules/notes/note?path=${NOTE}`))
          .content,
    )
    .toBe(v1);
  // 복원도 새 버전으로 남는다
  const after = await versions(page, NOTE_ABS);
  expect(after.items[0]).toMatchObject({ source: "restore", phase: "after" });
});

test("파일: SMB에서 덮어쓴 파일을 정보 보기 '버전' 탭에서 미리 보고 복원, 지운 파일은 '삭제된 파일의 버전'에 (T11.8, T11.9)", async () => {
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "report.txt",
    content: "1분기 보고서 초안",
  });
  await expect
    .poll(async () => (await versions(page, `${DIR}/report.txt`)).items.length, { timeout: 30_000 })
    .toBeGreaterThan(0);
  externalWrite(`${DIR}/report.txt`, "SMB에서 실수로 덮어씀");
  await expect
    .poll(async () => (await versions(page, `${DIR}/report.txt`)).items.length, { timeout: 30_000 })
    .toBe(2);

  await closeWindows(page);
  await openApp(page, "files", { path: DIR });
  const w = win(page, "files");
  const row = w.getByTestId("file-row").filter({ hasText: "report.txt" });
  await row.click({ button: "right" });
  await page.getByTestId("files-versions").click();
  const dialog = page.getByTestId("properties-dialog");
  const vrows = dialog.getByTestId("version-row");
  await expect(vrows).toHaveCount(2);
  await vrows.nth(1).getByRole("button", { name: "미리보기" }).click();
  await expect(dialog.getByTestId("version-preview")).toContainText("1분기 보고서 초안");
  await shot(page, "03-file-versions-tab");
  await vrows.nth(1).getByRole("button", { name: "이 버전으로 복원" }).click();
  await page.getByTestId("version-restore-confirm").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "되돌렸습니다" }),
  ).toBeVisible();
  const raw = await page.request.get(
    `/api/modules/files/raw?path=${encodeURIComponent(`${DIR}/report.txt`)}`,
  );
  expect(await raw.text()).toBe("1분기 보고서 초안");
  await dialog.getByRole("button", { name: "닫기", exact: true }).last().click();
  await expect(dialog).toHaveCount(0);

  // SMB에서 지운 파일
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "old-plan.md",
    content: "# 지난 계획",
  });
  await expect
    .poll(async () => (await versions(page, `${DIR}/old-plan.md`)).items.length, {
      timeout: 30_000,
    })
    .toBe(1);
  externalWrite(`${DIR}/old-plan.md`, null);
  await expect
    .poll(
      async () =>
        (
          await api<{ items: Array<{ path: string }> }>(page, "GET", "/api/versions/deleted")
        ).items.map((d) => d.path),
      { timeout: 30_000 },
    )
    .toContain(`${DIR}/old-plan.md`);
  await w.getByTestId("sidebar-deleted").click();
  await expect(
    w.getByTestId("deleted-version-row").filter({ hasText: `${DIR}/old-plan.md` }),
  ).toBeVisible();
  await shot(page, "04-deleted-file-versions");
});

test("공유 링크: 설정에서 재인증 후 켜고, 파일 메뉴에서 만들고, 로그인 없이 받는다. 횟수/비밀번호/폐기 (T11.13~T11.19)", async ({
  browser,
}) => {
  await closeWindows(page);
  await openApp(page, "settings", { tab: "history" });
  const s = win(page, "settings");
  const toggle = s.getByTestId("share-enabled");
  if ((await toggle.getAttribute("data-state")) !== "checked") await toggle.click();
  await s.getByTestId("share-save").click();
  await reauthIfNeeded(page);
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "공유 링크 설정을 저장했습니다" }),
  ).toBeVisible();
  // Q7: 기본 허용 대역이 인터넷이라 경고가 보인다
  await expect(s.getByTestId("share-allowlist-warning")).toContainText("인터넷");
  await shot(page, "05-settings-history-share");

  await closeWindows(page);
  await openApp(page, "files", { path: DIR });
  const w = win(page, "files");
  await w.getByTestId("file-row").filter({ hasText: "report.txt" }).click({ button: "right" });
  await page.getByTestId("files-share").click();
  const dialog = page.getByTestId("share-dialog");
  await dialog.getByLabel("다운로드 횟수").fill("2");
  await dialog.getByLabel("메모").fill("거래처 전달용");
  await dialog.getByRole("button", { name: "링크 만들기" }).click();
  await reauthIfNeeded(page);
  const urlInput = dialog.getByTestId("share-url");
  await expect(urlInput).toHaveValue(/\/s\/[A-Za-z0-9_-]{43}$/);
  const url = await urlInput.inputValue();
  await shot(page, "06-share-dialog-created");
  await page.keyboard.press("Escape");

  // 로그인하지 않은 브라우저
  const guest = await browser.newContext({
    locale: "ko-KR",
    viewport: { width: 1000, height: 700 },
  });
  const pub = await guest.newPage();
  await pub.goto(url);
  await expect(pub.getByRole("heading", { name: "report.txt" })).toBeVisible();
  await expect(pub.getByText("남은 다운로드 2회")).toBeVisible();
  if (SHOTS) await pub.screenshot({ path: "docs/screenshots/phase-11/07-public-share-page.png" });
  for (let i = 0; i < 2; i++) {
    const res = await pub.request.get(`${url}/download`);
    expect(res.headers()["content-disposition"]).toMatch(/^attachment/);
    expect(await res.text()).toBe("1분기 보고서 초안");
  }
  // 횟수 초과 → 없는 링크와 같은 페이지
  await pub.goto(url);
  await expect(pub.getByRole("heading", { name: "링크를 열 수 없습니다" })).toBeVisible();

  // 비밀번호 걸린 폴더 링크 (API로 만든다: 세션 + 재인증)
  await api(page, "POST", "/api/modules/files/new-file", {
    dir: DIR,
    name: "notes.md",
    content: "# 공유 메모",
  });
  const created = await api<{ url: string }>(page, "POST", "/api/shares", {
    path: DIR,
    expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    password: "벚꽃 2026",
    notify: true,
  });
  await pub.goto(created.url);
  await expect(pub.getByRole("heading", { name: "비밀번호가 필요합니다" })).toBeVisible();
  await pub.getByLabel("비밀번호").fill("틀린 비밀번호");
  await pub.getByRole("button", { name: "확인" }).click();
  await expect(pub.getByText("비밀번호가 맞지 않습니다")).toBeVisible();
  if (SHOTS)
    await pub.screenshot({ path: "docs/screenshots/phase-11/08-public-share-password.png" });
  await pub.getByLabel("비밀번호").fill("벚꽃 2026");
  await pub.getByRole("button", { name: "확인" }).click();
  await expect(pub.getByRole("link", { name: "notes.md" })).toBeVisible();
  await expect(pub.getByRole("link", { name: "ZIP으로 모두 받기" })).toBeVisible();
  if (SHOTS) await pub.screenshot({ path: "docs/screenshots/phase-11/09-public-share-folder.png" });
  const zip = await pub.request.get(`${created.url}/zip`);
  expect(zip.headers()["content-disposition"]).toContain(
    `attachment; filename="${DIR.slice(1)}.zip"`,
  );

  // 링크 목록: 접근 기록, 즉시 폐기
  await w.getByTestId("sidebar-shares").click();
  const view = w.getByTestId("shares-view");
  const folderRow = view
    .getByTestId("share-row")
    .filter({ hasText: DIR })
    .filter({ hasText: "사용 중" });
  await folderRow.getByRole("button", { name: "접근 기록" }).click();
  await expect(view.getByTestId("share-access-log")).toContainText("비밀번호 실패");
  await shot(page, "10-share-links-access-log");
  await folderRow.getByTestId("share-revoke").click();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "폐기했습니다" }),
  ).toBeVisible();
  await pub.goto(created.url);
  await expect(pub.getByRole("heading", { name: "링크를 열 수 없습니다" })).toBeVisible();
  await guest.close();
});

test("monitor: 버전 저장소 사용량 (T11.12)", async () => {
  await closeWindows(page);
  await openApp(page, "monitor");
  const card = win(page, "monitor").getByTestId("monitor-versions");
  await expect(card).toContainText("버전");
  await expect(card).toContainText(/파일 \d+개/);
  await shot(page, "11-monitor-versions");
});
