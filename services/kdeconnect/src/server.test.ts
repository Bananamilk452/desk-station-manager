import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isAllowedPhoneAddress, isTailnetAddress, type KdeBridgeEvent } from "@desk/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { Clipboard } from "./clipboard.ts";
import { watchClipboard } from "./clipboard.ts";
import type { DbusCall, DbusClient, DbusSignal } from "./dbus.ts";
import { createKdeBridge, inboxName, parseSignalPath, parseSms, resolveInside } from "./kde.ts";
import { bearerMatches, createBridgeServer, fromTailnet } from "./server.ts";

const TOKEN = "k".repeat(43);
const PHONE = "desk_e2e_fake_phone_00000000000001";
const DP = `/modules/kdeconnect/devices/${PHONE}`;
/** dbus-native가 주는 ConversationMessage variant: [[타입], [(event, body, a(s), date, type, read, thread, uid, sub, a(xsss))]] */
const SMS_STRUCT = [
  [{ type: "(" }],
  [[1, "택배 도착", [["+82 10-3333-4444"]], 1700000000000, 1, 0, 2, 1008, 1, []]],
];

/** 가짜 kdeconnectd: 기기 하나, 호출 기록 */
function fakeDbus() {
  const calls: DbusCall[] = [];
  const sets: Array<{ name: string; value: string[] }> = [];
  const listeners = new Set<(s: DbusSignal) => void>();
  const state = {
    paired: true,
    reachable: true,
    plugins: [
      "kdeconnect_battery",
      "kdeconnect_share",
      "kdeconnect_notifications",
      "kdeconnect_contacts",
      "kdeconnect_sms",
      "kdeconnect_runcommand",
    ],
    addresses: [] as string[],
    pairingRequests: [] as string[],
  };
  const client: DbusClient = {
    call: (c) => {
      calls.push(c);
      if (c.member === "devices") return Promise.resolve([PHONE, "bad id!"]);
      if (c.member === "selfId") return Promise.resolve("self0000000000000000000000000000");
      if (c.member === "announcedName") return Promise.resolve("데스크");
      if (c.member === "loadedPlugins") return Promise.resolve(state.plugins);
      if (c.member === "activeNotifications") return Promise.resolve(["1", "x/../2"]);
      if (c.member === "activeConversations") return Promise.resolve([SMS_STRUCT]);
      return Promise.resolve(null);
    },
    getAll: (p, iface) => {
      if (p === "/modules/kdeconnect")
        return Promise.resolve({
          customDevices: state.addresses,
          pairingRequests: state.pairingRequests,
        });
      if (p === DP)
        return Promise.resolve({
          name: "테스트 폰",
          type: "phone",
          isReachable: state.reachable,
          isPaired: state.paired,
          pairState: state.paired ? 3 : 0,
          verificationKey: "025EC549",
        });
      if (p === `${DP}/battery`) return Promise.resolve({ charge: 87, isCharging: true });
      if (p.startsWith(`${DP}/notifications/`) && iface.endsWith("notification"))
        return Promise.resolve({
          appName: "메시지",
          title: "엄마",
          text: "저녁?",
          ticker: "",
          dismissable: true,
        });
      return Promise.reject(new Error("no object"));
    },
    setStrings: (_p, _i, name, value) => {
      sets.push({ name, value });
      state.addresses = value;
      return Promise.resolve();
    },
    onSignal: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    hasOwner: () => Promise.resolve(true),
    close: () => undefined,
  };
  const signal = (s: Partial<DbusSignal> & { path: string; member: string }) => {
    for (const fn of listeners) fn({ iface: "", body: [], ...s });
  };
  return { client, calls, sets, state, signal };
}

const fakeClipboard = (): Clipboard & { value: string | null } => {
  const c = {
    value: null as string | null,
    read: () => Promise.resolve(c.value),
    write: (t: string) => {
      c.value = t;
      return Promise.resolve();
    },
  };
  return c;
};

let dir: string;
let filesRoot: string;
let inbox: string;
let vcards: string;
const servers: Array<{ close: () => void }> = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kdc-"));
  filesRoot = path.join(dir, "files");
  inbox = path.join(dir, "inbox");
  vcards = path.join(dir, "vcards");
  await mkdir(path.join(filesRoot, "docs"), { recursive: true });
  await mkdir(inbox);
  await mkdir(path.join(vcards, `kdeconnect-${PHONE}`), { recursive: true });
  await writeFile(path.join(filesRoot, "docs", "보고서.txt"), "hello");
  await writeFile(path.join(dir, "secret.txt"), "outside");
});
afterEach(async () => {
  for (const s of servers.splice(0)) s.close();
  await rm(dir, { recursive: true, force: true });
});

function bridge(db = fakeDbus(), cb = fakeClipboard()) {
  const kde = createKdeBridge({
    dbus: db.client,
    clipboard: cb,
    filesRoot,
    inboxDir: "/data/inbox",
    vcardDir: vcards,
    contactsTimeoutMs: 200,
  });
  return { kde, db, cb };
}

async function start(b = bridge()) {
  const { server } = createBridgeServer({ token: TOKEN, kde: b.kde });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = (p: string, init: RequestInit & { auth?: boolean } = {}) =>
    fetch(`${base}${p}`, {
      ...init,
      headers: {
        ...(init.auth === false ? {} : { authorization: `Bearer ${TOKEN}` }),
        "content-type": "application/json",
      },
    });
  return { base, req, ...b };
}

describe("인증과 tailnet 차단 🔒", () => {
  it("Bearer 토큰은 정확히 같아야 한다", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(TOKEN, TOKEN)).toBe(false);
    expect(bearerMatches(undefined, TOKEN)).toBe(false);
  });
  it("tailnet에서 온 연결이나 tailnet 주소로 들어온 연결을 알아본다", () => {
    expect(fromTailnet("100.101.102.103", "172.20.0.5")).toBe(true);
    expect(fromTailnet("::ffff:100.64.0.1", "172.20.0.5")).toBe(true);
    expect(fromTailnet("172.20.0.2", "100.88.1.1")).toBe(true);
    expect(fromTailnet("fd7a:115c:a1e0::1", "::1")).toBe(true);
    expect(fromTailnet("172.20.0.2", "172.20.0.5")).toBe(false);
    expect(fromTailnet("100.128.0.1", "10.0.0.1")).toBe(false);
  });
  it("토큰 없는 요청과 WS는 401, /health는 열려 있다", async () => {
    const s = await start();
    expect((await s.req("/status", { auth: false })).status).toBe(401);
    expect(await (await s.req("/health", { auth: false })).json()).toEqual({
      ok: true,
      daemon: true,
    });
    const ws = new WebSocket(`${s.base.replace("http", "ws")}/events`);
    const [, res] = (await once(ws, "unexpected-response")) as [unknown, { statusCode: number }];
    expect(res.statusCode).toBe(401);
  });
});

describe("폰 주소 검증 🔒", () => {
  it("tailnet/사설망 IP만 허용한다", () => {
    for (const ok of [
      "100.64.0.1",
      "100.127.255.254",
      "10.1.2.3",
      "172.16.0.9",
      "192.168.1.20",
      "fd7a:115c:a1e0::5",
      "fd00::1",
    ])
      expect([ok, isAllowedPhoneAddress(ok)]).toEqual([ok, true]);
    for (const bad of [
      "8.8.8.8",
      "100.128.0.1",
      "127.0.0.1",
      "169.254.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "192.168.1.255",
      "0.0.0.0",
      "::1",
      "2001:db8::1",
      "phone.local",
      "10.0.0.1/8",
      "1.2.3",
    ])
      expect([bad, isAllowedPhoneAddress(bad)]).toEqual([bad, false]);
    expect(isTailnetAddress("100.100.100.100")).toBe(true);
  });
  it("PUT /addresses는 공인 IP를 거부하고 허용된 주소만 kdeconnectd에 쓴다", async () => {
    const s = await start();
    const bad = await s.req("/addresses", {
      method: "PUT",
      body: JSON.stringify({ addresses: ["8.8.8.8"] }),
    });
    expect(bad.status).toBe(400);
    const ok = await s.req("/addresses", {
      method: "PUT",
      body: JSON.stringify({ addresses: ["100.70.1.2", "100.70.1.2"] }),
    });
    expect(ok.status).toBe(200);
    expect(s.db.sets).toEqual([{ name: "customDevices", value: ["100.70.1.2"] }]);
    expect(s.db.calls.some((c) => c.member === "forceOnNetworkChange")).toBe(true);
  });
});

describe("상태/기기", () => {
  it("기기 목록을 읽고 형식이 틀린 ID는 버린다", async () => {
    const s = await start();
    const st = (await (await s.req("/status")).json()) as {
      devices: Array<{ id: string; battery: unknown; pairState: string; verificationKey: string }>;
      name: string;
    };
    expect(st.name).toBe("데스크");
    expect(st.devices).toHaveLength(1);
    expect(st.devices[0]).toMatchObject({
      id: PHONE,
      pairState: "paired",
      verificationKey: "025EC549",
      battery: { charge: 87, charging: true },
    });
  });
  it("기기 ID와 알림 ID 형식을 검사한다 (D-Bus 경로 주입 방지)", async () => {
    const s = await start();
    expect((await s.req("/devices/..%2Fx/ping", { method: "POST", body: "{}" })).status).toBe(400);
    expect(
      (await s.req(`/devices/${PHONE}/notifications/1;rm/dismiss`, { method: "POST" })).status,
    ).toBe(400);
    const list = (await (await s.req(`/devices/${PHONE}/notifications`)).json()) as {
      items: unknown[];
    };
    // "x/../2"는 버린다
    expect(list.items).toHaveLength(1);
  });
  it("페어링이 끝나면 허용 목록 밖 플러그인을 끈다", async () => {
    const b = bridge();
    b.db.signal({ path: DP, member: "pairStateChanged", body: [3] });
    await new Promise((r) => setTimeout(r, 20));
    const disabled = b.db.calls.filter((c) => c.member === "setPluginEnabled").map((c) => c.body);
    expect(disabled).toEqual([["kdeconnect_runcommand", false]]);
  });
  it("페어링되지 않았거나 연결되지 않은 기기로는 보내지 않는다", async () => {
    const s = await start();
    s.db.state.paired = false;
    const r = await s.req(`/devices/${PHONE}/ping`, { method: "POST", body: "{}" });
    expect(r.status).toBe(409);
  });
});

describe("파일 보내기 경로 검증 🔒", () => {
  it("파일 볼륨 안의 일반 파일만 보낸다", async () => {
    const s = await start();
    const ok = await s.req(`/devices/${PHONE}/share`, {
      method: "POST",
      body: JSON.stringify({ path: "/docs/보고서.txt" }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ name: "보고서.txt", size: 5 });
    const share = s.db.calls.find((c) => c.member === "shareUrl");
    expect(share?.body?.[0]).toBe(
      pathToFileURL(
        path.join(
          await import("node:fs/promises").then((f) => f.realpath(filesRoot)),
          "docs",
          "보고서.txt",
        ),
      ).href,
    );
    for (const bad of ["/../secret.txt", "docs/보고서.txt", "/docs", "/nope.txt"]) {
      const r = await s.req(`/devices/${PHONE}/share`, {
        method: "POST",
        body: JSON.stringify({ path: bad }),
      });
      expect([bad, r.status >= 400]).toEqual([bad, true]);
    }
  });
  it("밖을 가리키는 심볼릭 링크는 거부한다", async () => {
    try {
      await symlink(path.join(dir, "secret.txt"), path.join(filesRoot, "link.txt"));
    } catch {
      return; // Windows에서 권한이 없으면 건너뛴다
    }
    await expect(resolveInside(filesRoot, "/link.txt")).rejects.toThrow("밖");
  });
});

describe("이벤트", () => {
  it("D-Bus 시그널을 브리지 이벤트로 바꾼다 (알림, 파일, 페어링 요청)", async () => {
    const b = bridge();
    const events: KdeBridgeEvent[] = [];
    b.kde.subscribe((e) => events.push(e));
    b.db.signal({ path: `${DP}/notifications`, member: "notificationPosted", body: ["1"] });
    b.db.signal({
      path: `${DP}/share`,
      member: "shareReceived",
      body: ["file:///data/inbox/%ED%8F%B0.txt"],
    });
    b.db.signal({ path: `${DP}/share`, member: "shareReceived", body: ["file:///etc/passwd"] });
    b.db.state.pairingRequests = [PHONE];
    b.db.signal({ path: "/modules/kdeconnect", member: "pairingRequestsChanged" });
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toContainEqual({
      type: "notification",
      deviceId: PHONE,
      notification: {
        id: "1",
        appName: "메시지",
        title: "엄마",
        text: "저녁?",
        ticker: "",
        dismissable: true,
      },
    });
    expect(events).toContainEqual({ type: "file", deviceId: PHONE, name: "폰.txt" });
    expect(events.filter((e) => e.type === "file")).toHaveLength(1);
    expect(events).toContainEqual({ type: "pairingRequest", deviceId: PHONE });
  });
  it("WS /events로 이벤트를 보낸다", async () => {
    const s = await start();
    const ws = new WebSocket(`${s.base.replace("http", "ws")}/events`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const got: unknown[] = [];
    ws.on("message", (d: Buffer) => got.push(JSON.parse(d.toString("utf8"))));
    await once(ws, "open");
    s.db.signal({ path: "/modules/kdeconnect", member: "deviceListChanged" });
    await new Promise((r) => setTimeout(r, 50));
    ws.close();
    expect(got).toContainEqual({ type: "devices" });
  });
  it("시그널 경로와 inbox 이름을 엄격히 해석한다", () => {
    expect(parseSignalPath(`${DP}/notifications/12`)).toEqual({
      deviceId: PHONE,
      sub: "notifications",
    });
    expect(parseSignalPath("/modules/kdeconnect/devices/short")).toBeNull();
    expect(inboxName("/data/inbox", "file:///data/inbox/a.txt")).toBe("a.txt");
    expect(inboxName("/data/inbox", "file:///data/inbox/sub/a.txt")).toBeNull();
    expect(inboxName("/data/inbox", "file:///data/inbox/../x")).toBeNull();
    expect(inboxName("/data/inbox", "https://x/y")).toBeNull();
  });
});

describe("연락처", () => {
  it("동기화 시그널을 기다렸다가 캐시의 vCard만 읽는다 (링크/큰 파일/이름 규칙 밖 제외)", async () => {
    const b = bridge();
    const vdir = path.join(vcards, `kdeconnect-${PHONE}`);
    await writeFile(path.join(vdir, "7.vcf"), "BEGIN:VCARD\nFN:김철수\nEND:VCARD\n");
    await writeFile(path.join(vdir, "notes.txt"), "x");
    await writeFile(path.join(vdir, "big.vcf"), "x".repeat(300_000));
    const p = b.kde.contacts(PHONE);
    setTimeout(
      () =>
        b.db.signal({ path: `${DP}/contacts`, member: "localCacheSynchronized", body: [["7"]] }),
      30,
    );
    const r = await p;
    expect(r.stale).toBe(false);
    expect(r.vcards).toEqual([{ uid: "7", vcard: "BEGIN:VCARD\nFN:김철수\nEND:VCARD\n" }]);
  });
  it("폰이 응답하지 않으면 캐시를 stale로 돌려준다", async () => {
    const b = bridge();
    const r = await b.kde.contacts(PHONE);
    expect(r).toEqual({ vcards: [], stale: true });
  });
});

describe("클립보드", () => {
  it("처음에 클립보드가 비어 있어도 폰에서 온 첫 값을 알린다", async () => {
    const cb = fakeClipboard();
    cb.value = "";
    const seen: string[] = [];
    const w = watchClipboard(cb, (t) => seen.push(t), 10);
    await new Promise((r) => setTimeout(r, 30));
    cb.value = "첫 복사";
    await new Promise((r) => setTimeout(r, 30));
    w.stop();
    expect(seen).toEqual(["첫 복사"]);
  });
  it("폰에서 바뀐 값만 알리고 처음 값과 브리지가 쓴 값은 알리지 않는다", async () => {
    const cb = fakeClipboard();
    cb.value = "처음";
    const seen: string[] = [];
    const w = watchClipboard(cb, (t) => seen.push(t), 10);
    await new Promise((r) => setTimeout(r, 30));
    cb.value = "폰에서 복사";
    await new Promise((r) => setTimeout(r, 30));
    w.noteWritten("내가 보냄");
    cb.value = "내가 보냄";
    await new Promise((r) => setTimeout(r, 30));
    w.stop();
    expect(seen).toEqual(["폰에서 복사"]);
  });
  it("보내기는 X 클립보드에 쓰고 sendClipboard를 부른다", async () => {
    const s = await start();
    const r = await s.req(`/devices/${PHONE}/clipboard`, {
      method: "POST",
      body: JSON.stringify({ text: "안녕" }),
    });
    expect(r.status).toBe(200);
    expect(s.cb.value).toBe("안녕");
    expect(s.db.calls.some((c) => c.member === "sendClipboard")).toBe(true);
  });
});

describe("문자 (ADR 041)", () => {
  it("ConversationMessage 구조체를 문자로 바꾸고 형식이 틀리면 버린다", () => {
    expect(parseSms(SMS_STRUCT)).toEqual({
      threadId: 2,
      id: 1008,
      body: "택배 도착",
      addresses: ["+82 10-3333-4444"],
      date: 1700000000000,
      type: 1,
      read: false,
      outgoing: false,
    });
    expect(parseSms([[{}], [[1, "보냄", [["010"]], 1, 2, 1, 3, 4, -1, []]]])?.outgoing).toBe(true);
    expect(parseSms([[{}], [["x", 1]]])).toBeNull();
    expect(parseSms("nope")).toBeNull();
  });
  it("시그널로 받은 문자를 캐시에 넣고 이벤트로 보낸다. 대화를 읽으면 오래된 순", async () => {
    const b = bridge();
    const events: KdeBridgeEvent[] = [];
    b.kde.subscribe((e) => events.push(e));
    const iface = "org.kde.kdeconnect.device.conversations";
    b.db.signal({
      path: DP,
      iface,
      member: "conversationCreated",
      body: [[[{}], [[1, "첫째", [["010"]], 100, 1, 1, 7, 1, -1, []]]]],
    });
    b.db.signal({
      path: DP,
      iface,
      member: "conversationUpdated",
      body: [[[{}], [[1, "둘째", [["010"]], 200, 2, 1, 7, 2, -1, []]]]],
    });
    expect(events.filter((e) => e.type === "sms")).toHaveLength(2);
    // 대화를 다시 읽을 때 kdeconnectd가 같은 문자를 다시 보내도 이벤트는 다시 보내지 않는다 (새로 고침 고리 방지)
    b.db.signal({
      path: DP,
      iface,
      member: "conversationUpdated",
      body: [[[{}], [[1, "둘째", [["010"]], 200, 2, 1, 7, 2, -1, []]]]],
    });
    expect(events.filter((e) => e.type === "sms")).toHaveLength(2);
    setTimeout(
      () => b.db.signal({ path: DP, iface, member: "conversationLoaded", body: [7, 2] }),
      20,
    );
    const thread = await b.kde.smsThread(PHONE, 7, 50);
    expect(thread.map((m) => m.body)).toEqual(["첫째", "둘째"]);
    expect(b.db.calls.find((c) => c.member === "requestConversation")?.body).toEqual([7, 0, 50]);
  });
  it("대화 목록: 스레드마다 최근 문자 하나", async () => {
    const s = await start();
    const r = (await (await s.req(`/devices/${PHONE}/sms`)).json()) as {
      items: Array<{ body: string }>;
    };
    expect(r.items.map((m) => m.body)).toEqual(["택배 도착"]);
    expect(s.db.calls.some((c) => c.member === "requestAllConversationThreads")).toBe(true);
  });
  it("보내기: 번호/본문 검증 후 sendSms(avsavx)로 보낸다", async () => {
    const s = await start();
    const ok = await s.req(`/devices/${PHONE}/sms`, {
      method: "POST",
      body: JSON.stringify({ addresses: ["010-5555-6666"], text: "안녕" }),
    });
    expect(ok.status).toBe(200);
    const sent = s.db.calls.find((c) => c.member === "sendSms");
    expect(sent?.signature).toBe("avsavx");
    expect(sent?.body).toEqual([[["(s)", ["010-5555-6666"]]], "안녕", [], -1]);
    for (const bad of [
      { addresses: ["abc"], text: "x" },
      { addresses: ["010-1"], text: "" },
      { addresses: [], text: "x" },
    ]) {
      const r = await s.req(`/devices/${PHONE}/sms`, { method: "POST", body: JSON.stringify(bad) });
      expect(r.status).toBe(400);
    }
    expect((await s.req(`/devices/${PHONE}/sms/1;2`)).status).toBe(400);
  });
  it("문자 플러그인이 없으면 409", async () => {
    const s = await start();
    s.db.state.plugins = ["kdeconnect_share"];
    expect((await s.req(`/devices/${PHONE}/sms`)).status).toBe(409);
  });
});
