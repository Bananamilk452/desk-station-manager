import { execFileSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// 2단계 완료 기준 (TASK): 웹에서 파일 CRUD/컬럼 뷰/퀵룩이 되고, SMB로 마운트해 같은 파일을 확인한다.
// phase1.spec.ts가 설치를 끝낸 인스턴스를 전제로 한다 (같은 패스워드).
// E2E_SCREENSHOTS=1이면 docs/screenshots/phase-2/에 화면을 남긴다.
// E2E_SMB=1이면 `docker compose exec samba smbclient`로 SMB 쪽에서 같은 파일을 확인한다 (infra/compose.yaml 스택).

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const SMB = process.env["E2E_SMB"] === "1";
const SMB_USER = "desk";
const SMB_PASS = "smb-share-password-2026";
const FILES = "/api/modules/files";

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1440, height: 900 } });

async function shot(p: Page, name: string) {
  if (SHOTS) await p.screenshot({ path: `docs/screenshots/phase-2/${name}.png` });
}

async function login(p: Page) {
  await p.goto("/login");
  await p.getByLabel("패스워드").fill(PASSWORD);
  await p.getByRole("button", { name: "패스워드로 로그인" }).click();
  await expect(p.getByTestId("desktop")).toBeVisible();
  // 이전 테스트가 남긴 창을 닫는다
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  while ((await close.count()) > 0) await close.first().click();
}

// 로그인은 한 번만 한다 (로그인 rate limit). 테스트마다 창만 정리한다.
let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await login(page);
});
test.afterAll(async () => {
  await page.close();
});

async function reset(p: Page) {
  await p.goto("/");
  await expect(p.getByTestId("desktop")).toBeVisible();
  // 레이아웃 복원(기기 설정 조회 후)이 끝난 뒤에 창을 닫는다
  await expect(p.getByTestId("health")).toHaveAttribute("data-status", "ok");
  await p.waitForTimeout(800);
  const close = p.getByTestId("window").getByRole("button", { name: "닫기" });
  while ((await close.count()) > 0) await close.first().click();
  await p.waitForTimeout(300);
}

async function openFromLauncher(p: Page, name: string) {
  await p.getByRole("button", { name: "시작", exact: true }).click();
  // 버튼 이름은 "<아이콘> <앱 이름>" (이름이 같은 접미사로 끝나는 앱을 구분한다)
  await p
    .getByRole("dialog", { name: "앱 런처" })
    .getByRole("button", { name: new RegExp(`(^|\\s)${name}$`) })
    .click();
}

function origin(p: Page) {
  return { origin: new URL(p.url()).origin };
}

async function upload(req: APIRequestContext, p: Page, dir: string, name: string, data: Buffer) {
  const s = await req.post(`${FILES}/uploads`, {
    headers: origin(p),
    data: { dir, name, size: data.length, conflict: "overwrite" },
  });
  expect(s.status()).toBe(200);
  const { id } = (await s.json()) as { id: string };
  const put = await req.put(`${FILES}/uploads/${id}?offset=0`, { headers: origin(p), data });
  expect(put.status()).toBe(200);
  const done = await req.post(`${FILES}/uploads/${id}/complete`, { headers: origin(p) });
  expect(done.status()).toBe(200);
}

async function mkdir(req: APIRequestContext, p: Page, dir: string, name: string) {
  await req.post(`${FILES}/mkdir`, { headers: origin(p), data: { dir, name, parents: true } });
}

/** 브라우저 캔버스로 그림 파일을 만든다 (테스트 의존성 없이) */
async function makeImage(p: Page, label: string, from: string, to: string): Promise<Buffer> {
  const b64 = await p.evaluate(
    async ([l, a, b]) => {
      const c = document.createElement("canvas");
      c.width = 1200;
      c.height = 800;
      const g = c.getContext("2d");
      if (g === null) return "";
      const grad = g.createLinearGradient(0, 0, 1200, 800);
      grad.addColorStop(0, a ?? "#fff");
      grad.addColorStop(1, b ?? "#000");
      g.fillStyle = grad;
      g.fillRect(0, 0, 1200, 800);
      g.fillStyle = "rgba(255,255,255,0.3)";
      g.beginPath();
      g.arc(380, 320, 200, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#fff";
      g.font = "bold 110px sans-serif";
      g.fillText(l ?? "", 70, 720);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
      const buf = new Uint8Array(await (blob ?? new Blob()).arrayBuffer());
      let s = "";
      for (const x of buf) s += String.fromCharCode(x);
      return btoa(s);
    },
    [label, from, to],
  );
  return Buffer.from(b64, "base64");
}

function pdf(lines: string[]): Buffer {
  const content = `BT /F1 28 Tf 72 720 Td (${lines[0]}) Tj /F1 14 Tf 0 -40 Td ${lines
    .slice(1)
    .map((l) => `(${l}) Tj 0 -22 Td`)
    .join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}

function smbclient(cmd: string): string {
  return execFileSync(
    "docker",
    [
      "compose",
      "-f",
      "infra/compose.yaml",
      "exec",
      "-T",
      "samba",
      "smbclient",
      "//127.0.0.1/files",
      "-U",
      `${SMB_USER}%${SMB_PASS}`,
      "-m",
      "SMB3",
      "-c",
      cmd,
    ],
    { encoding: "utf8" },
  );
}

test("예시 파일 준비 (업로드 API)", async () => {
  await reset(page);
  const req = page.request;
  await mkdir(req, page, "/", "사진");
  await mkdir(req, page, "/사진", "2026 여행");
  const pics: Array<[string, string, string]> = [
    ["벚꽃", "#f9a8d4", "#be185d"],
    ["바다", "#93c5fd", "#1e3a8a"],
    ["숲", "#86efac", "#14532d"],
    ["노을", "#fde68a", "#92400e"],
    ["밤하늘", "#c4b5fd", "#4c1d95"],
  ];
  for (const [i, [label, a, b]] of pics.entries()) {
    await upload(
      req,
      page,
      "/사진/2026 여행",
      `${label}-${i + 1}.jpg`,
      await makeImage(page, `${label} ${i + 1}`, a, b),
    );
  }
  await mkdir(req, page, "/", "문서");
  await upload(
    req,
    page,
    "/문서",
    "분기 보고서.pdf",
    pdf([
      "Quarterly Report 2026 Q4",
      "Revenue grew 12% quarter over quarter.",
      "New: files, notes, SMB share.",
    ]),
  );
  await upload(
    req,
    page,
    "/문서",
    "회의록.md",
    Buffer.from(
      "---\ntitle: 12월 정기 회의\ntags: [회의, 업무]\n---\n# 12월 정기 회의\n\n## 안건\n- [x] 파일 관리자 컬럼 보기 확인\n- [ ] SMB 공유 테스트\n\n| 항목 | 담당 |\n|---|---|\n| files | 준수 |\n| notes | 준수 |\n\n> 다음 회의는 1월 첫째 주.\n",
    ),
  );
  await upload(
    req,
    page,
    "/문서",
    "설정 예시.yaml",
    Buffer.from("server:\n  port: 8080\n  tls: true\nfeatures:\n  - files\n  - notes\n"),
  );
  await mkdir(req, page, "/", "Notes");
  await upload(
    req,
    page,
    "/Notes",
    "시작하기.md",
    Buffer.from(
      "---\ntitle: 시작하기\ntags: [안내]\n---\n# 시작하기\n\n[[프로젝트/Desk Station]]과 [[독서 목록]]을 참고.\n\n#안내\n",
    ),
  );
  await mkdir(req, page, "/Notes", "프로젝트");
  await upload(
    req,
    page,
    "/Notes/프로젝트",
    "Desk Station.md",
    Buffer.from(
      "---\ntags: [프로젝트]\n---\n# Desk Station\n\n개인 서버용 웹 데스크톱. [[시작하기]]에서 시작.\n",
    ),
  );
  await upload(
    req,
    page,
    "/Notes",
    "독서 목록.md",
    Buffer.from("# 독서 목록\n\n- 클린 아키텍처\n\n[[시작하기]]로 돌아가기 #개인\n"),
  );
});

test("파일: 목록/아이콘/컬럼 보기, 퀵룩, PDF 뷰어", async () => {
  await reset(page);
  await openFromLauncher(page, "파일");
  const win = page.locator('[data-testid=window][data-app="files"]');
  await win.getByRole("button", { name: "최대화" }).click();
  await expect(win.getByTestId("file-row").filter({ hasText: "사진" })).toBeVisible();
  await shot(page, "01-files-list");

  // 컬럼 보기: 사진 → 2026 여행 → 벚꽃 사진을 고르면 미리보기 열
  await win.getByRole("radio", { name: "컬럼 보기" }).click();
  await win.getByTestId("column-item").filter({ hasText: "사진" }).click();
  await win.getByTestId("column-item").filter({ hasText: "2026 여행" }).click();
  await win.getByTestId("column-item").filter({ hasText: "벚꽃-1.jpg" }).click();
  await expect(win.getByTestId("column-preview").locator("img")).toBeVisible();
  await expect(win.getByTestId("breadcrumb")).toContainText("2026 여행");
  await shot(page, "02-files-column-view");

  // 아이콘 보기: 썸네일
  await win.getByRole("radio", { name: "아이콘 보기" }).click();
  await expect(win.getByTestId("file-cell").first().locator("img")).toBeVisible();
  await shot(page, "03-files-icon-view");

  // 퀵룩 (Space): 마크다운
  await win.getByRole("radio", { name: "목록 보기" }).click();
  await win.getByRole("treeitem", { name: /문서/ }).first().click();
  await win.getByTestId("file-row").filter({ hasText: "회의록.md" }).click();
  await page.keyboard.press("Space");
  const ql = win.getByTestId("quicklook");
  await expect(ql).toContainText("12월 정기 회의");
  await expect(ql.locator("table")).toBeVisible();
  await shot(page, "04-quicklook-markdown");
  // 코드 (← 이웃 파일)
  await page.keyboard.press("ArrowLeft");
  await expect(ql).toContainText("설정 예시.yaml");
  await expect(ql.locator(".cm-content")).toContainText("port: 8080");
  await page.keyboard.press("Escape");
  await expect(ql).toHaveCount(0);

  // PDF는 내장 뷰어 창으로 열린다 (열기 연결 T2.21)
  await win.getByTestId("file-row").filter({ hasText: "분기 보고서.pdf" }).dblclick();
  const viewer = page.getByTestId("files-viewer");
  await expect(viewer.getByTestId("pdf-page")).toHaveText("1 / 1");
  await expect(viewer.getByTestId("pdf-canvas")).toBeVisible();
  await shot(page, "05-pdf-viewer");
  await page
    .locator("[data-testid=window]")
    .filter({ has: viewer })
    .getByRole("button", { name: "닫기" })
    .click();
});

test("파일: 새 폴더, 이름 바꾸기(F2), 복사/붙여넣기, 드래그 이동, 휴지통/복원, 정보, 업로드", async () => {
  await reset(page);
  await openFromLauncher(page, "파일");
  const win = page.locator('[data-testid=window][data-app="files"]');
  await win.getByRole("button", { name: "최대화" }).click();
  await win.getByRole("treeitem", { name: /문서/ }).first().click();
  const rows = win.getByTestId("file-row");
  await expect(rows.filter({ hasText: "회의록.md" })).toBeVisible();

  // 새 폴더
  await win.getByRole("button", { name: "새 폴더" }).click();
  await page.getByLabel("폴더 이름").fill("보관");
  await page.getByRole("button", { name: "확인" }).click();
  await expect(rows.filter({ hasText: "보관" })).toBeVisible();

  // F2 이름 바꾸기
  await rows.filter({ hasText: "설정 예시.yaml" }).click();
  await page.keyboard.press("F2");
  await win.getByLabel("새 이름").fill("config.yaml");
  await page.keyboard.press("Enter");
  await expect(rows.filter({ hasText: "config.yaml" })).toBeVisible();

  // 복사/붙여넣기: 같은 폴더에 붙이면 "이름 (2)"
  await rows.filter({ hasText: "config.yaml" }).click();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(rows.filter({ hasText: "config (2).yaml" })).toBeVisible();

  // 드래그로 폴더에 이동 (dnd-kit)
  const src = rows.filter({ hasText: "config (2).yaml" });
  const dst = rows.filter({ hasText: "보관" });
  const a = await src.boundingBox();
  const b = await dst.boundingBox();
  if (a === null || b === null) throw new Error("no box");
  await page.mouse.move(a.x + 80, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 120, a.y + 40, { steps: 5 });
  await page.mouse.move(b.x + 80, b.y + b.height / 2, { steps: 10 });
  await expect(win.getByTestId("drag-preview")).toBeVisible();
  await page.mouse.up();
  await expect(rows.filter({ hasText: "config (2).yaml" })).toHaveCount(0);
  await rows.filter({ hasText: "보관" }).dblclick();
  await expect(rows.filter({ hasText: "config (2).yaml" })).toBeVisible();
  await win.getByRole("button", { name: "상위 폴더" }).click();

  // 컨텍스트 메뉴 → 휴지통으로 이동
  await rows.filter({ hasText: "config.yaml" }).click({ button: "right" });
  await expect(page.getByTestId("files-context-menu")).toBeVisible();
  await shot(page, "06-context-menu");
  await page.getByRole("menuitem", { name: "휴지통으로 이동" }).click();
  await expect(rows.filter({ hasText: "config.yaml" })).toHaveCount(0);

  // 휴지통에서 복원
  await win.getByTestId("sidebar-trash").click();
  const trashRow = win.getByTestId("trash-row").filter({ hasText: "config.yaml" });
  await expect(trashRow).toContainText("/문서/config.yaml");
  await trashRow.click();
  await shot(page, "07-trash");
  await win.getByRole("button", { name: "복원" }).click();
  await expect(trashRow).toHaveCount(0);
  await win.getByRole("treeitem", { name: /문서/ }).first().click();
  await expect(rows.filter({ hasText: "config.yaml" })).toBeVisible();

  // 정보 보기 (폴더 크기 계산)
  await rows.filter({ hasText: "보관" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "정보 보기" }).click();
  await expect(page.getByTestId("properties-dialog")).toContainText("파일 1개");
  await shot(page, "08-properties");
  await page.getByRole("button", { name: "닫기" }).last().click();

  // 업로드 (파일 선택) → 작업 패널
  await win.getByTestId("upload-input").setInputFiles({
    name: "업로드 테스트.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("웹에서 올린 파일\n".repeat(1000)),
  });
  await expect(rows.filter({ hasText: "업로드 테스트.txt" })).toBeVisible();
  await win.getByTestId("tasks-button").click();
  await expect(page.getByTestId("task-panel").getByTestId("task-row").first()).toHaveAttribute(
    "data-state",
    "done",
  );
  await shot(page, "09-task-panel");
  await page.keyboard.press("Escape");

  // 경로 탈출은 API에서 막힌다
  const bad = await page.request.get(`${FILES}/list?path=${encodeURIComponent("/../../etc")}`);
  expect(bad.status()).toBe(400);
});

test("메모: 편집 자동 저장, 위키링크로 새 메모, 백링크, 그래프", async () => {
  await reset(page);
  await openFromLauncher(page, "메모");
  const win = page.locator('[data-testid=window][data-app="notes"]');
  await win.getByRole("button", { name: "최대화" }).click();
  await win.getByTestId("note-item").filter({ hasText: "시작하기" }).click();
  await expect(win.getByTestId("frontmatter")).toContainText("안내");
  await expect(win.getByTestId("backlinks")).toContainText("Desk Station");

  // 편집 → 디바운스 저장
  await win.locator("[data-testid=note-editor] .cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n새 할 일은 [[할 일 목록]]에 적는다.");
  await expect(win.getByTestId("save-status")).toHaveAttribute("data-status", "saved");
  const saved = await page.request.get(
    `/api/modules/notes/note?path=${encodeURIComponent("시작하기.md")}`,
  );
  expect(((await saved.json()) as { content: string }).content).toContain("[[할 일 목록]]");
  await shot(page, "10-notes-editor");

  // 없는 메모의 위키링크를 누르면 새로 만든다
  await win.getByTestId("note-preview").getByRole("link", { name: "할 일 목록" }).click();
  await expect(win.getByTestId("note-path")).toHaveText("할 일 목록.md");
  await expect(win.getByTestId("backlinks")).toContainText("시작하기");

  // 그래프
  await win.getByTestId("graph-toggle").click();
  await expect(win.getByTestId("graph-node")).toHaveCount(4);
  // 시뮬레이션이 끝나면 화면에 맞게 확대된다
  await page.waitForTimeout(4000);
  await shot(page, "11-notes-graph");
});

test("파일 관리자에서 .md를 열면 메모 앱으로 열린다", async () => {
  await reset(page);
  await openFromLauncher(page, "파일");
  const win = page.locator('[data-testid=window][data-app="files"]');
  await win.getByRole("treeitem", { name: /문서/ }).first().click();
  await win.getByTestId("file-row").filter({ hasText: "회의록.md" }).dblclick();
  const notes = page.locator('[data-testid=window][data-app="notes"]');
  await expect(notes.getByTestId("note-path")).toHaveText("/문서/회의록.md");
  await expect(notes.getByTestId("note-preview")).toContainText("12월 정기 회의");
});

test("SMB: 설정에서 계정 만들기(재인증), SMB로 같은 파일 확인", async () => {
  await reset(page);
  await page.goto("/app/settings?tab=network-drive");
  const win = page.locator('[data-testid=window][data-app="settings"]');
  await expect(win.getByText("SMB(445 포트)를 인터넷에 열지 마세요")).toBeVisible();
  await win.getByLabel("사용자 이름").fill(SMB_USER);
  await win.getByLabel("SMB 비밀번호").fill(SMB_PASS);
  await win.getByLabel("비밀번호 확인").fill(SMB_PASS);
  await win.getByRole("button", { name: "저장 (본인 확인)" }).click();
  // 로그인 직후라 재인증이 유효하면 바로 저장되고, 아니면 본인 확인 다이얼로그가 뜬다
  const reauth = page.getByLabel(/패스워드/).and(page.locator("#reauth-password"));
  if (await reauth.isVisible().catch(() => false)) {
    await reauth.fill(PASSWORD);
    await page.getByRole("button", { name: "확인" }).click();
  }
  await expect(win.getByTestId("smb-status")).toContainText("사용 중");
  await shot(page, "12-settings-network-drive");

  if (!SMB) test.skip(true, "E2E_SMB=1이 아니면 smbclient 확인은 건너뛴다");

  // samba가 계정 파일 변경을 반영할 때까지 기다린다 (entrypoint는 3초마다 확인)
  await expect
    .poll(
      () => {
        try {
          return smbclient("ls");
        } catch (err) {
          return String(err);
        }
      },
      { timeout: 20_000 },
    )
    .toContain("Notes");

  // 웹에서 만든 파일이 SMB에 보인다
  const listing = smbclient("cd 문서; ls");
  expect(listing).toContain("회의록.md");
  expect(listing).toContain("업로드 테스트.txt");
  // 내부 폴더(.desk)는 SMB에서 보이지 않는다
  expect(smbclient("ls")).not.toContain(".desk");

  // SMB로 만든 파일이 웹에 바로 보인다 (chokidar 변경 감지 → SSE)
  await reset(page);
  await page.goto("/app/files?path=/문서");
  const files = page.locator('[data-testid=window][data-app="files"]');
  await expect(files.getByTestId("file-row").filter({ hasText: "회의록.md" })).toBeVisible();
  smbclient(
    'cd 문서; mkdir "SMB에서 만든 폴더"; put /etc/hostname "SMB에서 만든 폴더/hostname.txt"',
  );
  await expect(files.getByTestId("file-row").filter({ hasText: "SMB에서 만든 폴더" })).toBeVisible({
    timeout: 15_000,
  });
  await files.getByTestId("file-row").filter({ hasText: "SMB에서 만든 폴더" }).dblclick();
  await expect(files.getByTestId("file-row").filter({ hasText: "hostname.txt" })).toBeVisible();
  await shot(page, "13-file-from-smb");
});
