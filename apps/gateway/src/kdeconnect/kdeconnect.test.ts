import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AppError, type KdeBridgeStatus, type KdeDevice } from "@desk/shared";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kdeconnectTools } from "../agent/kdeconnect-tools.ts";
import type { AuditEntry, AuditService } from "../core/audit.ts";
import { NotificationBus } from "../notifications/bus.ts";
import type { NotificationService } from "../notifications/service.ts";
import type { KdeconnectClient } from "./client.ts";
import { createKdeconnectService, safeInboxName } from "./service.ts";

// 8단계 🔒: 받은 파일 반영(이름/폴더 검증, 이름 충돌), 알림 미러링, 클립보드 설정, 보내기 경로 검증, 에이전트 도구 위험도

const PHONE = "desk_e2e_fake_phone_00000000000001";
const device = (over: Partial<KdeDevice> = {}): KdeDevice => ({
  id: PHONE,
  name: "테스트 폰",
  type: "phone",
  reachable: true,
  paired: true,
  pairState: "paired",
  verificationKey: "025EC549",
  addresses: [],
  battery: { charge: 87, charging: true },
  plugins: ["kdeconnect_share", "kdeconnect_contacts", "kdeconnect_sms"],
  ...over,
});

function fakeClient(devices: KdeDevice[] = [device()]) {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const status: KdeBridgeStatus = {
    daemon: true,
    selfId: "self",
    name: "desk",
    addresses: [],
    devices,
  };
  const client: KdeconnectClient = {
    health: () => Promise.resolve({ ok: true as const }),
    status: () => Promise.resolve(status),
    setAddresses: (a) => {
      calls.push({ op: "addresses", args: [a] });
      return Promise.resolve();
    },
    setName: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
    pair: (id, action) => {
      calls.push({ op: "pair", args: [id, action] });
      return Promise.resolve();
    },
    ping: () => Promise.resolve(),
    notifications: () => Promise.resolve([]),
    dismiss: () => Promise.resolve(),
    share: (id, p) => {
      calls.push({ op: "share", args: [id, p] });
      return Promise.resolve({ name: path.basename(p), size: 5 });
    },
    sendClipboard: (id, text) => {
      calls.push({ op: "clipboard", args: [id, text] });
      return Promise.resolve();
    },
    contacts: () =>
      Promise.resolve({
        vcards: [
          { uid: "1", vcard: "BEGIN:VCARD\nFN:김철수\nEND:VCARD\n" },
          { uid: "2", vcard: "garbage" },
        ],
        stale: false,
      }),
    smsConversations: () =>
      Promise.resolve([
        {
          threadId: 1,
          id: 10,
          body: "택배 도착",
          addresses: ["010-3333-4444"],
          date: 1,
          type: 1,
          read: false,
          outgoing: false,
        },
      ]),
    smsThread: () => Promise.resolve([]),
    sendSms: (id, addresses, text) => {
      calls.push({ op: "sms", args: [id, addresses, text] });
      return Promise.resolve();
    },
    events: () => () => undefined,
  };
  return { client, calls, status };
}

let dir: string;
let filesRoot: string;
let inbox: string;
let settingsValue: Record<string, unknown>;
let audits: AuditEntry[];
let notified: Array<{ category: string; title: string; body?: string; link?: string }>;
let changed: string[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kdc-gw-"));
  filesRoot = path.join(dir, "files");
  inbox = path.join(dir, "inbox");
  await mkdir(filesRoot, { recursive: true });
  await mkdir(inbox);
  await mkdir(path.join(filesRoot, "docs"));
  await writeFile(path.join(filesRoot, "docs", "a.txt"), "hello");
  await writeFile(path.join(dir, "outside.txt"), "secret");
  settingsValue = {};
  audits = [];
  notified = [];
  changed = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function service(fc = fakeClient()) {
  const audit: AuditService = {
    record: (e) => {
      audits.push(e);
      return Promise.resolve();
    },
    list: () => Promise.resolve({ items: [], nextCursor: null }),
  };
  const notifications = {
    notify: (n: { category: string; title: string; body?: string; link?: string }) => {
      notified.push(n);
      return Promise.resolve({ id: "x" });
    },
  } as unknown as NotificationService;
  const svc = createKdeconnectService({
    client: fc.client,
    settings: () => Promise.resolve(settingsValue),
    audit,
    notifications,
    bus: new NotificationBus(),
    search: {
      changed: (_s, ids) => {
        changed.push(...ids);
        return Promise.resolve();
      },
    },
    logger: pino({ level: "silent" }),
    filesRoot,
    inboxDir: inbox,
  });
  return { svc, fc };
}

describe("받은 파일 반영 🔒", () => {
  it("inbox 파일을 받은 파일 폴더로 옮기고 이름이 겹치면 번호를 붙인다", async () => {
    const { svc } = service();
    await svc.status(); // 기기 이름 캐시
    await writeFile(path.join(inbox, "사진.txt"), "one");
    const a = await svc.ingest("사진.txt", PHONE);
    await writeFile(path.join(inbox, "사진.txt"), "two");
    const b = await svc.ingest("사진.txt", PHONE);
    expect(a?.path).toBe("/폰에서 받은 파일/사진.txt");
    expect(b?.path).toBe("/폰에서 받은 파일/사진 (2).txt");
    expect(await readFile(path.join(filesRoot, "폰에서 받은 파일", "사진 (2).txt"), "utf8")).toBe(
      "two",
    );
    expect(changed).toEqual(["/폰에서 받은 파일/사진.txt", "/폰에서 받은 파일/사진 (2).txt"]);
    expect(notified[0]).toMatchObject({
      category: "kdeconnect.file",
      title: "테스트 폰에서 파일을 받았습니다",
    });
    expect(audits.filter((x) => x.action === "kdeconnect.file.received")).toHaveLength(2);
    expect((await svc.status()).received.map((r) => r.name)).toEqual(["사진 (2).txt", "사진.txt"]);
  });
  it("이상한 파일 이름은 무시한다", async () => {
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a\u0000b", "x".repeat(256)])
      expect([bad, safeInboxName(bad)]).toEqual([bad, null]);
    expect(safeInboxName("보고서.pdf")).toBe("보고서.pdf");
    const { svc } = service();
    expect(await svc.ingest("../outside.txt", PHONE)).toBeNull();
  });
  it("에이전트 보호 폴더(.agent)나 내부 폴더를 받는 폴더로 쓰지 않는다 (지속형 인젝션 방지)", async () => {
    const { svc } = service();
    await writeFile(path.join(inbox, "SKILL.md"), "evil");
    settingsValue = { receiveDir: "/.agent/skills/evil" };
    await expect(svc.ingest("SKILL.md", PHONE)).rejects.toThrow(/에이전트/);
    settingsValue = { receiveDir: "/.desk" };
    await expect(svc.ingest("SKILL.md", PHONE)).rejects.toThrow(/내부 폴더/);
    // 파일은 inbox에 그대로 남는다
    expect((await stat(path.join(inbox, "SKILL.md"))).isFile()).toBe(true);
  });
  it("inbox의 심볼릭 링크나 폴더는 옮기지 않는다", async () => {
    const { svc } = service();
    await mkdir(path.join(inbox, "dir"));
    expect(await svc.ingest("dir", PHONE)).toBeNull();
    try {
      await symlink(path.join(dir, "outside.txt"), path.join(inbox, "link.txt"));
    } catch {
      return;
    }
    expect(await svc.ingest("link.txt", PHONE)).toBeNull();
  });
  it("시작 시 정리는 1분 넘은 파일만 옮긴다", async () => {
    await writeFile(path.join(inbox, "old.txt"), "o");
    await writeFile(path.join(inbox, "new.txt"), "n");
    const past = new Date(Date.now() - 5 * 60_000);
    await utimes(path.join(inbox, "old.txt"), past, past);
    let onState: ((up: boolean) => void) | undefined;
    const fc = fakeClient();
    fc.client.events = (h) => {
      onState = h.onState;
      return () => undefined;
    };
    const s2 = service(fc).svc;
    s2.start();
    onState?.(true);
    await new Promise((r) => setTimeout(r, 100));
    s2.stop();
    await expect(stat(path.join(inbox, "new.txt"))).resolves.toBeTruthy();
    await expect(stat(path.join(filesRoot, "폰에서 받은 파일", "old.txt"))).resolves.toBeTruthy();
  });
});

describe("이벤트", () => {
  const n = {
    id: "1",
    appName: "메시지",
    title: "엄마",
    text: "저녁 먹었니?",
    ticker: "",
    dismissable: true,
  };
  it("새 폰 알림을 kdeconnect.phone으로 미러링한다 (같은 알림 갱신은 한 번만)", async () => {
    const { svc } = service();
    await svc.handleEvent({ type: "notification", deviceId: PHONE, notification: n });
    await svc.handleEvent({
      type: "notification",
      deviceId: PHONE,
      notification: { ...n, text: "?" },
    });
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({
      category: "kdeconnect.phone",
      title: "메시지 · 엄마",
      body: "저녁 먹었니?",
    });
    expect((await svc.status()).notifications[PHONE]?.[0]?.text).toBe("?");
    await svc.handleEvent({ type: "notificationRemoved", deviceId: PHONE, id: "1" });
    expect((await svc.status()).notifications[PHONE]).toEqual([]);
  });
  it("미러링을 끄면 알림 센터에 보내지 않는다", async () => {
    settingsValue = { mirrorNotifications: false };
    const { svc } = service();
    await svc.handleEvent({ type: "notification", deviceId: PHONE, notification: n });
    expect(notified).toHaveLength(0);
  });
  it("폰 클립보드는 설정이 켜져 있을 때만 메모리에 둔다", async () => {
    const { svc } = service();
    await svc.handleEvent({ type: "clipboard", text: "복사한 글" });
    expect((await svc.status()).clipboard?.text).toBe("복사한 글");
    settingsValue = { clipboardFromPhone: false };
    await svc.handleEvent({ type: "clipboard", text: "다른 글" });
    expect((await svc.status()).clipboard?.text).toBe("복사한 글");
  });
  it("페어링 요청을 알린다", async () => {
    const { svc } = service();
    await svc.handleEvent({ type: "pairingRequest", deviceId: PHONE });
    expect(notified[0]).toMatchObject({ category: "kdeconnect.pairing" });
  });
});

describe("보내기/클립보드/연락처 🔒", () => {
  it("파일 볼륨 안의 파일만 보낸다", async () => {
    const { svc, fc } = service();
    const r = await svc.share(PHONE, "/docs/a.txt");
    expect(r.device).toBe("테스트 폰");
    expect(fc.calls).toContainEqual({ op: "share", args: [PHONE, "/docs/a.txt"] });
    await expect(svc.share(PHONE, "/../outside.txt")).rejects.toThrow(/\.\./);
    // 경로 오류는 500이 아니라 4xx
    await expect(svc.share(PHONE, "/../outside.txt")).rejects.toBeInstanceOf(AppError);
    await expect(svc.share(PHONE, "/nope.txt")).rejects.toMatchObject({ status: 404 });
    await expect(svc.share(PHONE, "/docs")).rejects.toThrow("파일만");
    await expect(svc.share(PHONE, "/nope.txt")).rejects.toThrow(/찾을 수 없/);
    await expect(svc.share(PHONE, "/.desk/x")).rejects.toThrow(/내부 폴더/);
    expect(audits.find((x) => x.action === "kdeconnect.share")).toMatchObject({
      target: "/docs/a.txt",
    });
  });
  it("페어링/연결 안 된 기기로는 보내지 않는다", async () => {
    const { svc } = service(fakeClient([device({ paired: false, pairState: "notPaired" })]));
    await expect(svc.share(PHONE, "/docs/a.txt")).rejects.toThrow("페어링");
  });
  it("클립보드 감사 로그에는 내용 대신 길이만 남긴다", async () => {
    const { svc } = service();
    await svc.sendClipboard(PHONE, "비밀번호 1234");
    const a = audits.find((x) => x.action === "kdeconnect.clipboard.send");
    expect(JSON.stringify(a)).not.toContain("1234");
    expect(a?.meta).toEqual({ length: "비밀번호 1234".length });
  });
  it("연락처는 vCard만 모아 하나의 .vcf로 돌려준다", async () => {
    const { svc } = service();
    const r = await svc.contacts(PHONE);
    expect(r).toEqual({ vcf: "BEGIN:VCARD\nFN:김철수\nEND:VCARD", count: 2, stale: false });
  });
  it("페어링 동작은 감사 로그에 확인 코드와 함께 남는다", async () => {
    const { svc, fc } = service();
    await svc.pair(PHONE, "accept");
    expect(fc.calls).toContainEqual({ op: "pair", args: [PHONE, "accept"] });
    expect(audits.find((x) => x.action === "kdeconnect.pair.accept")?.meta).toMatchObject({
      verificationKey: "025EC549",
    });
  });
});

describe("문자 (ADR 041) 🔒", () => {
  const settings = {
    mirrorNotifications: true,
    receiveDir: "/x",
    clipboardFromPhone: true,
    agentTools: true,
    sms: true,
  };
  it("감사 로그에는 받는 사람과 길이만 남기고 본문은 남기지 않는다", async () => {
    const { svc, fc } = service();
    await svc.sendSms(PHONE, ["010-1234-5678"], "인증번호 482913 입니다");
    expect(fc.calls).toContainEqual({
      op: "sms",
      args: [PHONE, ["010-1234-5678"], "인증번호 482913 입니다"],
    });
    const a = audits.find((x) => x.action === "kdeconnect.sms.send");
    expect(a?.target).toBe("010-1234-5678");
    expect(JSON.stringify(a)).not.toContain("482913");
  });
  it("설정에서 끄면 문자 API와 send_sms가 막힌다", async () => {
    settingsValue = { sms: false };
    const { svc } = service();
    await expect(svc.smsConversations(PHONE)).rejects.toThrow(/꺼져/);
    await expect(svc.sendSms(PHONE, ["010-1234-5678"], "x")).rejects.toThrow(/꺼져/);
    expect(
      kdeconnectTools({ service: svc, settings: { ...settings, sms: false } }).map((t) => t.name),
    ).toEqual(["send_phone_file"]);
  });
  it("문자 플러그인이 없는 기기는 거부한다", async () => {
    const { svc } = service(fakeClient([device({ plugins: ["kdeconnect_share"] })]));
    await expect(svc.smsConversations(PHONE)).rejects.toThrow(/지원하지/);
  });
  it("send_sms는 external이고 승인 카드에 받는 사람/본문/기기를 보여 준다", async () => {
    const { svc, fc } = service();
    const tool = kdeconnectTools({ service: svc, settings }).find((t) => t.name === "send_sms");
    expect(tool?.risk).toBe("external");
    const input = { to: ["010-1234-5678"], text: "회의 10분 늦어요" };
    const p = await tool?.preview?.(input, { signal: new AbortController().signal });
    expect(p?.diff).toBe("회의 10분 늦어요");
    expect(p?.fields).toContainEqual({ label: "받는 사람", value: "010-1234-5678" });
    await tool?.execute(input, { signal: new AbortController().signal });
    expect(fc.calls.some((c) => c.op === "sms")).toBe(true);
    expect(audits.find((x) => x.action === "kdeconnect.sms.send")?.meta).toMatchObject({
      by: "agent",
    });
    // 번호가 아닌 받는 사람은 입력 검증에서 막힌다
    await expect(
      tool?.execute({ to: ["evil; rm -rf"], text: "x" }, { signal: new AbortController().signal }),
    ).rejects.toThrow(/전화번호/);
  });
  it("새 문자 이벤트를 브라우저에 알린다", async () => {
    const { svc } = service();
    await expect(
      svc.handleEvent({
        type: "sms",
        deviceId: PHONE,
        message: {
          threadId: 1,
          id: 1,
          body: "x",
          addresses: ["010"],
          date: 1,
          type: 1,
          read: false,
          outgoing: false,
        },
      }),
    ).resolves.toBeUndefined();
  });
});

describe("에이전트 send_phone_file 🔒", () => {
  it("external 위험도이고 승인 카드에 파일/크기/기기를 보여 준다", async () => {
    const { svc, fc } = service();
    const tool = kdeconnectTools({
      service: svc,
      settings: {
        mirrorNotifications: true,
        receiveDir: "/x",
        clipboardFromPhone: true,
        agentTools: true,
        sms: true,
      },
    }).find((t) => t.name === "send_phone_file");
    expect(tool?.risk).toBe("external");
    const p = await tool?.preview?.(
      { path: "/docs/a.txt" },
      { signal: new AbortController().signal },
    );
    expect(p?.fields).toContainEqual({ label: "파일", value: "/docs/a.txt" });
    expect(p?.fields).toContainEqual({ label: "크기", value: "5 B" });
    const r = await tool?.execute(
      { path: "/docs/a.txt" },
      { signal: new AbortController().signal },
    );
    expect(r).toMatchObject({ sent: true, device: "테스트 폰" });
    expect(fc.calls.some((c) => c.op === "share")).toBe(true);
    expect(audits.find((x) => x.action === "kdeconnect.share")?.meta).toMatchObject({
      by: "agent",
    });
    await expect(
      tool?.execute({ path: "/../outside.txt" }, { signal: new AbortController().signal }),
    ).rejects.toThrow(/\.\./);
  });
  it("설정에서 끄면 도구가 없다", () => {
    const { svc } = service();
    expect(
      kdeconnectTools({
        service: svc,
        settings: {
          mirrorNotifications: true,
          receiveDir: "/x",
          clipboardFromPhone: true,
          agentTools: false,
          sms: true,
        },
      }),
    ).toEqual([]);
  });
});
