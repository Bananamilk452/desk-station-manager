import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// 복구 테스트 (T14.16, 14단계 완료 기준): 서버 A에서 백업 → 단일 아카이브로 내보내기 → 빈 서버 B의 설치 마법사에서
// "백업에서 복원" → 다시 시작 → 로그인 → 데이터 확인. scripts/recovery-test.sh가 두 단계 사이에 스택을 지우고(down -v) 다시 띄운다.
//   RECOVERY_STEP=export  서버 A (새 설치)
//   RECOVERY_STEP=restore 서버 B (빈 서버)
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-14/에 마법사 화면을 남긴다.

const STEP = process.env["RECOVERY_STEP"] ?? "";
const TOKEN = process.env["E2E_SETUP_TOKEN"] ?? "e2e-setup-token-0123456789abcdef";
const PASSWORD = "recovery drill password 2026";
const BACKUP_PASSWORD = "recovery drill backup secret";
// test-results는 Playwright가 실행마다 비우므로 두 단계 사이의 아카이브는 따로 둔다
const OUT = path.resolve(process.env["RECOVERY_DIR"] ?? ".e2e-recovery");
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";

test.describe.configure({ mode: "serial", timeout: 300_000 });
test.use({ viewport: { width: 1280, height: 860 }, timezoneId: "Asia/Seoul", locale: "ko-KR" });

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  await p.waitForTimeout(500);
  await p.screenshot({ path: `docs/screenshots/phase-14/${name}.png` });
}

const origin = (p: Page) => ({ origin: new URL(p.url()).origin });

async function api<T>(
  p: Page,
  method: "GET" | "POST" | "PUT",
  url: string,
  data?: unknown,
): Promise<T> {
  const res = await p.request.fetch(url, {
    method,
    headers: origin(p),
    ...(data === undefined ? {} : { data }),
  });
  expect(res.ok(), `${method} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  const text = await res.text();
  return (text === "" ? {} : JSON.parse(text)) as T;
}

interface Run {
  id: string;
  kind: string;
  status: string;
  download: { name: string } | null;
}

test("서버 A: 설치 → 데이터 → S3 백업 → 아카이브 내보내기", async ({ page }) => {
  test.skip(STEP !== "export", "RECOVERY_STEP=export");
  await page.goto("/");
  // API로 빠르게 설치한다 (마법사 UI는 phase1/core E2E가 확인한다). 다시 돌리면 로그인만 한다
  const status = await api<{ installed: boolean }>(page, "GET", "/api/system/status");
  if (!status.installed) {
    await api(page, "POST", "/api/setup/token", { token: TOKEN });
    await api(page, "PUT", "/api/setup/basics", {
      locale: "ko",
      timezone: "Asia/Seoul",
      publicOrigin: null,
    });
    await api(page, "POST", "/api/setup/password", { password: PASSWORD });
    await api(page, "POST", "/api/setup/recovery-codes");
    await api(page, "POST", "/api/setup/complete");
  } else {
    await api(page, "POST", "/api/auth/login/password", { password: PASSWORD });
    await api(page, "POST", "/api/auth/reauth/password", { password: PASSWORD });
    for (const t of (
      await api<{ items: Array<{ id: string }> }>(page, "GET", "/api/backup/targets")
    ).items)
      await page.request.delete(`/api/backup/targets/${t.id}`, { headers: origin(page) });
  }

  const run = Date.now().toString(36);
  const marker = `복구 훈련 ${run}`;
  const dir = `/복구시험-${run}`;
  await api(page, "POST", "/api/modules/files/mkdir", { dir: "/", name: dir.slice(1) });
  await api(page, "POST", "/api/modules/files/new-file", { dir, name: "증거.md", content: marker });
  await api(page, "PUT", "/api/backup/password", {
    password: BACKUP_PASSWORD,
    confirmStored: true,
  });
  await api(page, "POST", "/api/backup/targets", {
    name: "복구 훈련 S3",
    config: {
      kind: "s3",
      endpoint: "http://mock-s3:7070",
      bucket: "desk-recovery",
      prefix: "drill",
      region: "us-east-1",
      pathStyle: true,
      accessKeyId: "e2e-access-key",
    },
    secrets: { secretAccessKey: "e2e-secret-key-0123456789" },
  });
  await api(page, "POST", "/api/backup/run", {});
  await expect
    .poll(
      async () =>
        (await api<{ items: Run[] }>(page, "GET", "/api/backup/runs")).items.find(
          (r) => r.kind === "backup",
        )?.status,
      {
        timeout: 120_000,
      },
    )
    .toBe("ok");
  const targets = await api<{ items: Array<{ id: string }> }>(page, "GET", "/api/backup/targets");
  const tid = targets.items[0]?.id ?? "";
  const snaps = await api<{ items: Array<{ id: string }> }>(
    page,
    "GET",
    `/api/backup/targets/${tid}/snapshots`,
  );
  const { runId } = await api<{ runId: string }>(
    page,
    "POST",
    `/api/backup/targets/${tid}/export`,
    {
      snapshot: snaps.items[0]?.id,
    },
  );
  await expect
    .poll(async () => (await api<Run>(page, "GET", `/api/backup/runs/${runId}`)).status, {
      timeout: 120_000,
    })
    .toBe("ok");
  const res = await page.request.get(`/api/backup/runs/${runId}/download`);
  expect(res.ok()).toBe(true);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, "desk-backup.tar"), await res.body());
  writeFileSync(path.join(OUT, "state.json"), JSON.stringify({ marker, dir }));
});

test("서버 B: 빈 서버의 마법사에서 아카이브로 복원 → 로그인 → 데이터 확인", async ({ page }) => {
  test.skip(STEP !== "restore", "RECOVERY_STEP=restore");
  const { marker, dir } = JSON.parse(readFileSync(path.join(OUT, "state.json"), "utf8")) as {
    marker: string;
    dir: string;
  };
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("설정 토큰").fill(TOKEN);
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByTestId("setup-restore")).toBeVisible();
  await shot(page, "12-wizard-choose");
  await page.getByTestId("setup-restore").click();
  await page.getByTestId("restore-archive-file").setInputFiles(path.join(OUT, "desk-backup.tar"));
  await page.getByTestId("restore-upload").click();
  const summary = page.getByTestId("restore-summary");
  await expect(summary).toContainText("같은 버전", { timeout: 60_000 });
  await expect(summary).toContainText("백업에 든 마스터 키를 씁니다");
  await page.getByTestId("restore-password").fill("wrong backup password");
  await page.getByTestId("restore-start").click();
  await expect(page.getByRole("alert")).toContainText("백업 암호가 맞지 않습니다");
  await page.getByTestId("restore-password").fill(BACKUP_PASSWORD);
  await shot(page, "13-wizard-archive");
  await page.getByTestId("restore-start").click();
  await expect(page.getByTestId("restore-progress")).toBeVisible();
  await shot(page, "14-wizard-restoring");
  // 복원 → 프로세스 종료 → compose가 다시 띄운다 → 로그인 화면
  await expect(page).toHaveURL(/\/login/, { timeout: 180_000 });
  await expect(page.getByTestId("restore-notice")).toBeVisible();
  await shot(page, "15-login-after-restore");
  await page.getByLabel("패스워드").fill(PASSWORD);
  await page.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(page.getByTestId("desktop")).toBeVisible();
  const raw = await page.request.get(
    `/api/modules/files/raw?path=${encodeURIComponent(`${dir}/증거.md`)}`,
  );
  expect(await raw.text()).toBe(marker);
  // 설정과 시크릿도 왔다: 저장소/백업 암호가 그대로이고 같은 저장소의 스냅샷을 읽을 수 있다
  const st = await api<{ configured: boolean; passwordSet: boolean }>(
    page,
    "GET",
    "/api/backup/status",
  );
  expect(st).toMatchObject({ configured: true, passwordSet: true });
  const targets = await api<{ items: Array<{ id: string; name: string }> }>(
    page,
    "GET",
    "/api/backup/targets",
  );
  expect(targets.items.map((t) => t.name)).toEqual(["복구 훈련 S3"]);
  // 설치 마법사는 잠겼다
  const locked = await page.request.get("/api/setup/state", { headers: origin(page) });
  expect(locked.status()).toBe(410);
});
