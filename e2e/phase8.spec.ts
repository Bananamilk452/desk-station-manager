import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// 8단계 완료 기준 (TASK/SPEC 9절): 폰 알림/파일 전송/연락처 가져오기가 동작한다.
// 실제 kdeconnectd(services/kdeconnect 이미지) + 가짜 폰(e2e/mock-phone, KDE Connect 프로토콜 v8)으로 돈다.
// 스택은 `--profile phone`으로 띄운다 (compose.e2e.yaml이 tailscale 자리를 잡고 가짜 폰을 172.31.250.10에 둔다).
// phase1~7 spec이 끝난 인스턴스를 전제로 한다. E2E_SCREENSHOTS=1이면 docs/screenshots/phase-8/에 화면을 남긴다.

const PASSWORD = "sakura blossom spring 2026";
const SHOTS = process.env["E2E_SCREENSHOTS"] === "1";
const PHONE_API = process.env["MOCK_PHONE_URL"] ?? "http://localhost:9200";
const PHONE_IP = "172.31.250.10";
const PHONE_ID = "desk_e2e_fake_phone_00000000000001";
const FILES = "/api/modules/files";

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let page: Page;

interface PhoneState {
  connected: boolean;
  paired: boolean;
  verificationKey: string | null;
  received: {
    files: Array<{ name: string; text: string }>;
    clipboard: string[];
    pings: string[];
    dismissed: string[];
  };
}

async function shot(p: Page, name: string) {
  if (SHOTS) await p.screenshot({ path: `docs/screenshots/phase-8/${name}.png` });
}
const origin = (p: Page) => ({ origin: new URL(p.url()).origin });
const win = (p: Page, app: string): Locator => p.locator(`[data-testid=window][data-app="${app}"]`);

async function phone(req: APIRequestContext, path: string, body?: unknown): Promise<unknown> {
  const r =
    body === undefined
      ? await req.get(`${PHONE_API}${path}`)
      : await req.post(`${PHONE_API}${path}`, { data: body });
  expect(r.ok(), `${path}: ${await r.text()}`).toBe(true);
  return r.json();
}
const phoneState = async (p: Page) => (await phone(p.request, "/state")) as PhoneState;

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
  // 다른 창에 가려진 닫기 버튼도 누를 수 있게 이벤트를 직접 보낸다
  while ((await close.count()) > 0) await close.first().dispatchEvent("click");
}

async function openApp(p: Page, appId: string, params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString();
  await p.goto(`/app/${appId}${qs === "" ? "" : `?${qs}`}`);
  await expect(win(p, appId).first()).toBeVisible();
}

/** 창 배치 복원으로 다시 뜬 다른 앱 창을 닫는다 (앞을 가리지 않게) */
async function closeOthers(p: Page, appId: string) {
  // 창 배치 복원은 모듈 목록을 받은 뒤 비동기로 끝난다
  await p.waitForTimeout(1500);
  const others = p
    .locator(`[data-testid=window]:not([data-app="${appId}"])`)
    .getByRole("button", { name: "닫기" });
  while ((await others.count()) > 0) await others.first().dispatchEvent("click");
}

async function upload(p: Page, dir: string, name: string, text: string) {
  await p.request.post(`${FILES}/mkdir`, {
    headers: origin(p),
    data: { dir: "/", name: dir.slice(1), parents: true },
  });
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
  // 다시 돌릴 때: 페어링을 풀고 폰 상태를 지운다
  const st = (await (await page.request.get("/api/kdeconnect/status")).json()) as {
    devices: Array<{ id: string; paired: boolean }>;
  };
  for (const d of st.devices.filter((x) => x.paired))
    await page.request.post(`/api/kdeconnect/devices/${d.id}/unpair`, { headers: origin(page) });
  await phone(page.request, "/reset", { autoAccept: true });
});
test.afterAll(async () => {
  await page.close();
});

test("폰 tailnet IP 등록 → 폰이 보인다 → 폰의 페어링 요청을 확인 코드 비교 후 수락 (T8.2~T8.7)", async () => {
  await openApp(page, "kdeconnect");
  const w = win(page, "kdeconnect");
  await expect(w.getByTestId("kdc-status")).toContainText("실행 중", { timeout: 60_000 });
  const already = (await w.getByTestId("kdc-address").filter({ hasText: PHONE_IP }).count()) > 0;
  if (!already) {
    await w.getByLabel("폰 tailnet IP").fill("8.8.8.8");
    await expect(w.getByText("tailnet(100.64.0.0/10) 또는 사설망 IP만 됩니다")).toBeVisible();
    await w.getByLabel("폰 tailnet IP").fill(PHONE_IP);
    await w.getByRole("button", { name: "추가" }).click();
    await reauthIfNeeded(page);
  }
  await expect(w.getByTestId("kdc-address").filter({ hasText: PHONE_IP })).toBeVisible();
  const card = w.locator(`[data-testid=device-card][data-device="${PHONE_ID}"]`);
  await expect(card).toContainText("테스트 폰", { timeout: 60_000 });
  await expect.poll(async () => (await phoneState(page)).connected, { timeout: 30_000 }).toBe(true);

  // 폰이 먼저 페어링을 요청한다 → 확인 코드가 양쪽에서 같다 → 수락(본인 확인)
  await phone(page.request, "/pair", {});
  await card.click();
  const view = w.getByTestId("device-view");
  await expect(view.getByTestId("pair-state")).toContainText("폰이 페어링을 요청함", {
    timeout: 20_000,
  });
  const key = (await view.getByTestId("verification-key").textContent())?.trim();
  expect(key).toMatch(/^[0-9A-F]{8}$/);
  await expect.poll(async () => (await phoneState(page)).verificationKey).toBe(key);
  await shot(page, "01-pairing-request");
  await view.getByRole("button", { name: "수락 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(view.getByTestId("pair-state")).toContainText("페어링됨", { timeout: 20_000 });
  await expect.poll(async () => (await phoneState(page)).paired).toBe(true);
  // 배터리 (T8.7)
  await phone(page.request, "/battery", { charge: 64, charging: true });
  await expect(view.getByTestId("battery")).toContainText("64%", { timeout: 15_000 });
  await expect(view.getByTestId("battery")).toContainText("충전 중");
  // 핑
  await view.getByRole("button", { name: "핑" }).click();
  await expect.poll(async () => (await phoneState(page)).received.pings.length).toBeGreaterThan(0);
  // 페어링 요청 알림 (kdeconnect.pairing)과 감사 로그
  const audit = (await (
    await page.request.get("/api/audit?limit=20&action=kdeconnect.pair.accept")
  ).json()) as {
    items: unknown[];
  };
  expect(audit.items.length).toBeGreaterThan(0);
  await shot(page, "02-device-paired");
});

test("폰 알림 → 폰 앱 목록 + 알림 센터 미러링, 닫으면 폰에서도 닫힌다 (T8.8)", async () => {
  const w = win(page, "kdeconnect");
  const id = `e2e-${Date.now()}`;
  await phone(page.request, "/notification", {
    id,
    appName: "메시지",
    title: "엄마",
    text: "저녁 먹었니? 🍚",
  });
  const item = w.getByTestId("phone-notification").filter({ hasText: "저녁 먹었니?" });
  await expect(item).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(async () => {
      const list = (await (
        await page.request.get("/api/notifications?category=kdeconnect.phone&limit=10")
      ).json()) as {
        items: Array<{ title: string; body: string | null }>;
      };
      return list.items.some(
        (n) => n.title === "메시지 · 엄마" && (n.body ?? "").includes("저녁 먹었니?"),
      );
    })
    .toBe(true);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  await page.getByTestId("notification-bell").click();
  await page.getByLabel("카테고리 필터").selectOption("kdeconnect.phone");
  await page.waitForTimeout(500);
  await shot(page, "03-phone-notification");
  await page.keyboard.press("Escape");
  await item.getByRole("button", { name: "엄마 알림 닫기" }).click();
  await expect(item).toBeHidden({ timeout: 10_000 });
  await expect.poll(async () => (await phoneState(page)).received.dismissed).toContain(id);
});

test("파일: 데스크 → 폰 보내기, 폰 → 데스크 받기 (받은 파일 폴더로 옮김, T8.9)", async () => {
  await upload(page, "/phase8", "보고서.txt", "데스크에서 보낸 보고서 ✓");
  const w = win(page, "kdeconnect");
  await w.getByRole("tab", { name: "파일" }).click();
  await w
    .getByLabel("폰으로 보낼 파일 (파일 앱에서 끌어다 놓아도 됩니다)")
    .fill("/phase8/보고서.txt");
  await w.getByRole("button", { name: "보내기" }).click();
  await expect
    .poll(
      async () =>
        (await phoneState(page)).received.files.find((f) => f.name === "보고서.txt")?.text,
      {
        timeout: 30_000,
      },
    )
    .toBe("데스크에서 보낸 보고서 ✓");
  // 파일 볼륨 밖 경로는 거부
  const bad = await page.request.post(`/api/kdeconnect/devices/${PHONE_ID}/share`, {
    headers: origin(page),
    data: { path: "/../etc/passwd" },
  });
  expect(bad.status()).toBeGreaterThanOrEqual(400);
  expect(bad.status()).toBeLessThan(500);

  const name = `폰사진-${Date.now()}.txt`;
  await phone(page.request, "/file", { name, text: "폰에서 찍은 사진 대신 글" });
  await expect(w.getByTestId("received-file").filter({ hasText: name })).toBeVisible({
    timeout: 30_000,
  });
  const list = (await (
    await page.request.get(`${FILES}/list?path=${encodeURIComponent("/폰에서 받은 파일")}`)
  ).json()) as {
    entries?: Array<{ name: string }>;
    items?: Array<{ name: string }>;
  };
  expect((list.entries ?? list.items ?? []).map((e) => e.name)).toContain(name);
  const raw = await page.request.get(
    `${FILES}/raw?path=${encodeURIComponent(`/폰에서 받은 파일/${name}`)}`,
  );
  expect(await raw.text()).toBe("폰에서 찍은 사진 대신 글");
  await shot(page, "04-files");
});

test("클립보드: 폰 → 데스크 표시, 데스크 → 폰 보내기 (T8.10)", async () => {
  const w = win(page, "kdeconnect");
  await w.getByRole("tab", { name: "클립보드" }).click();
  await phone(page.request, "/clipboard", { text: "폰에서 복사한 주소: 서울시 중구 1" });
  await expect(w.getByTestId("phone-clipboard")).toContainText("서울시 중구 1", {
    timeout: 20_000,
  });
  await w.getByLabel("폰으로 보낼 글").fill("데스크에서 보낸 글 📋");
  await w.getByRole("button", { name: "폰 클립보드로 보내기" }).click();
  await expect
    .poll(async () => (await phoneState(page)).received.clipboard, { timeout: 20_000 })
    .toContain("데스크에서 보낸 글 📋");
  // 감사 로그에 내용은 없다
  const audit = await (
    await page.request.get("/api/audit?limit=5&action=kdeconnect.clipboard.send")
  ).text();
  expect(audit).not.toContain("데스크에서 보낸 글");
  await shot(page, "05-clipboard");
});

test("연락처: 폰 연락처를 가져오기 화면으로 → 중복(전화 같음) 병합 미리보기 → 반영 (T8.11)", async () => {
  await phone(page.request, "/contacts", {
    contacts: [
      {
        uid: "101",
        vcard: "BEGIN:VCARD\nVERSION:2.1\nFN:홍길동\nTEL;CELL:010-1234-5678\nEND:VCARD",
      },
      {
        uid: "102",
        vcard:
          "BEGIN:VCARD\nVERSION:2.1\nFN:이폰수\nTEL;CELL:010-7777-8888\nEMAIL:phone@example.com\nEND:VCARD",
      },
    ],
  });
  // 다시 돌릴 때: 지난번에 가져온 "이폰수"를 지워 새로 추가되는 경우를 본다
  const found = (await (
    await page.request.get("/api/modules/contacts/lookup?q=이폰수")
  ).json()) as {
    items: Array<{ uid: string }>;
  };
  for (const it of found.items)
    await page.request.delete(`/api/modules/contacts/contacts/${encodeURIComponent(it.uid)}`, {
      headers: origin(page),
    });
  const w = win(page, "kdeconnect");
  await w.getByRole("tab", { name: "연락처" }).click();
  await w.getByRole("button", { name: "연락처 가져오기" }).click();
  const dlg = page.getByTestId("import-dialog");
  await expect(dlg.getByTestId("import-phone")).toBeVisible();
  await dlg.getByRole("button", { name: "폰에서 불러오기" }).click();
  await expect(dlg.getByTestId("import-summary")).toContainText("2명", { timeout: 30_000 });
  await expect(dlg.getByTestId("import-preview")).toContainText("홍길동");
  await expect(dlg.getByTestId("import-preview")).toContainText("전화 같음");
  await expect(dlg.getByTestId("import-preview")).toContainText("이폰수");
  await expect(dlg.getByTestId("import-summary")).toContainText("새로 추가 1");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(400);
  await shot(page, "06-contacts-import");
  await dlg.getByRole("button", { name: "가져오기" }).click();
  await expect(dlg).toBeHidden({ timeout: 20_000 });
  const ct = win(page, "contacts");
  await expect(ct.getByTestId("contact-row").filter({ hasText: "이폰수" })).toBeVisible({
    timeout: 15_000,
  });
  const audit = (await (
    await page.request.get("/api/audit?limit=5&action=kdeconnect.contacts.fetch")
  ).json()) as {
    items: unknown[];
  };
  expect(audit.items.length).toBeGreaterThan(0);
});

test("에이전트 send_phone_file: external이라 승인 + 본인 확인 후에만 폰으로 보낸다 (T8.9)", async () => {
  await upload(page, "/phase8", "에이전트 메모.txt", "에이전트가 보낸 메모");
  await closeWindows(page);
  await openApp(page, "agent");
  const w = win(page, "agent");
  await w.getByRole("tab", { name: "대화" }).click();
  await w.getByRole("button", { name: "새 대화" }).click();
  await w.getByLabel("에이전트에게 요청").fill("메모 파일을 폰으로 전송해 줘");
  await w.getByRole("button", { name: "시작" }).click();
  const chat = w.getByTestId("agent-chat");
  await expect(chat).toHaveAttribute("data-status", "waiting_approval", { timeout: 60_000 });
  const card = chat.getByTestId("approval-card").last();
  await expect(card).toContainText("폰으로 파일 보내기");
  await expect(card).toContainText("/phase8/에이전트 메모.txt");
  await expect(card).toContainText("테스트 폰");
  // 승인 전에는 폰에 없다
  expect((await phoneState(page)).received.files.some((f) => f.name === "에이전트 메모.txt")).toBe(
    false,
  );
  await shot(page, "07-agent-send-approval");
  await card.getByRole("button", { name: "승인 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(chat).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
  await expect
    .poll(
      async () =>
        (await phoneState(page)).received.files.find((f) => f.name === "에이전트 메모.txt")?.text,
      {
        timeout: 30_000,
      },
    )
    .toBe("에이전트가 보낸 메모");
  await expect(chat.getByTestId("msg-assistant").last()).toContainText("폰 전송 결과");
});

test("문자: 대화 목록(연락처 이름) → 대화 보기 → 답장/새 문자 수신 → 새 대화는 확인 후 보내기 (ADR 041)", async () => {
  await phone(page.request, "/sms/seed", {
    messages: [
      { address: "010-1234-5678", body: "오늘 저녁 7시 어때요?", type: 1, minutesAgo: 30 },
      { address: "010-1234-5678", body: "좋아요!", type: 2, minutesAgo: 25 },
      { address: "010-1234-5678", body: "그럼 강남역 11번 출구에서 봐요", type: 1, minutesAgo: 20 },
      { address: "1588-0000", body: "[택배] 오늘 도착 예정입니다", type: 1, minutesAgo: 5 },
    ],
  });
  await closeWindows(page);
  await openApp(page, "kdeconnect", { device: PHONE_ID });
  await closeOthers(page, "kdeconnect");
  const w = win(page, "kdeconnect");
  await w.getByRole("tab", { name: "문자" }).click();
  const conv = w.getByTestId("sms-conversation");
  // 목록은 최신순이다. kdeconnectd는 데몬이 떠 있는 동안 지난 대화도 기억하므로 가장 최근 것을 본다
  await expect(conv.filter({ hasText: "택배" }).first()).toBeVisible({ timeout: 20_000 });
  // 010-1234-5678은 연락처의 홍길동 (3단계)
  const hong = conv.filter({ hasText: "강남역" }).first();
  await expect(hong).toContainText("홍길동");
  await hong.click();
  const thread = w.getByTestId("sms-thread");
  await expect(thread.getByTestId("sms-message")).toHaveCount(3, { timeout: 20_000 });
  await expect(thread.getByTestId("sms-message").nth(1)).toHaveAttribute("data-outgoing", "1");
  await expect(thread.getByTestId("sms-message").first()).toContainText("오늘 저녁 7시");

  // 답장 → 폰이 보낸다 → 대화에 내 문자로 보인다
  await w.getByLabel("답장").fill("네, 7시에 봬요");
  await w.getByRole("button", { name: "문자 보내기" }).click();
  await expect
    .poll(
      async () =>
        (
          (await phone(page.request, "/state")) as {
            received: { sms: Array<{ body: string; addresses: string[] }> };
          }
        ).received.sms,
    )
    .toContainEqual({ addresses: ["010-1234-5678"], body: "네, 7시에 봬요" });
  await expect(
    thread.getByTestId("sms-message").filter({ hasText: "네, 7시에 봬요" }),
  ).toHaveAttribute("data-outgoing", "1", { timeout: 20_000 });
  // 폰에 새 문자가 오면 바로 보인다
  await phone(page.request, "/sms/incoming", {
    address: "010-1234-5678",
    body: "도착하면 연락 주세요 🙂",
  });
  await expect(
    thread.getByTestId("sms-message").filter({ hasText: "도착하면 연락 주세요" }),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  await shot(page, "08-sms-thread");

  // 새 대화: 번호 검증 → 확인 창 → 보내기
  await w.getByRole("button", { name: "새 문자" }).click();
  const box = w.getByTestId("sms-new");
  await box.getByLabel("받는 사람 번호").fill("hello");
  await expect(box.getByText("전화번호 형식이 아닙니다")).toBeVisible();
  await box.getByLabel("받는 사람 번호").fill("010-9999-0000");
  await box.getByLabel("새 문자 내용").fill("처음 연락드립니다");
  await box.getByRole("button", { name: "보내기" }).click();
  const dlg = page.getByRole("alertdialog");
  await expect(dlg).toContainText("010-9999-0000에게 폰으로 문자를 보냅니다");
  await dlg.getByRole("button", { name: "보내기" }).click();
  await expect
    .poll(
      async () =>
        (
          (await phone(page.request, "/state")) as {
            received: { sms: Array<{ body: string; addresses: string[] }> };
          }
        ).received.sms,
    )
    .toContainEqual({ addresses: ["010-9999-0000"], body: "처음 연락드립니다" });
  // 감사 로그에 본문은 없다
  const audit = await (
    await page.request.get("/api/audit?limit=10&action=kdeconnect.sms.send")
  ).text();
  expect(audit).toContain("010-9999-0000");
  expect(audit).not.toContain("처음 연락드립니다");
});

test("에이전트 send_sms: external이라 승인 + 본인 확인 후에만 문자를 보낸다 (ADR 041)", async () => {
  await closeWindows(page);
  await openApp(page, "agent");
  await closeOthers(page, "agent");
  const w = win(page, "agent");
  await w.getByRole("tab", { name: "대화" }).click();
  await w.getByRole("button", { name: "새 대화" }).click();
  await w.getByLabel("에이전트에게 요청").fill("홍길동에게 회의 늦는다고 문자 해 줘");
  await w.getByRole("button", { name: "시작" }).click();
  const chat = w.getByTestId("agent-chat");
  await expect(chat).toHaveAttribute("data-status", "waiting_approval", { timeout: 60_000 });
  const card = chat.getByTestId("approval-card").last();
  await expect(card).toContainText("문자 보내기");
  await expect(card).toContainText("010-1234-5678");
  await expect(card).toContainText("회의가 10분 늦어집니다");
  const before = (await phone(page.request, "/state")) as {
    received: { sms: Array<{ body: string }> };
  };
  expect(before.received.sms.some((m) => m.body === "회의가 10분 늦어집니다")).toBe(false);
  await shot(page, "09-agent-send-sms-approval");
  await card.getByRole("button", { name: "승인 (본인 확인)" }).click();
  await reauthIfNeeded(page);
  await expect(chat).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
  await expect
    .poll(async () =>
      (
        (await phone(page.request, "/state")) as { received: { sms: Array<{ body: string }> } }
      ).received.sms.map((m) => m.body),
    )
    .toContain("회의가 10분 늦어집니다");
  await expect(chat.getByTestId("msg-assistant").last()).toContainText("문자 전송 결과");
});
