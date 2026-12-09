import { schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { serverModule as kdeconnectModule } from "@desk/module-kdeconnect/server";
import type { KdeBridgeStatus } from "@desk/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KdeconnectClient, PairAction } from "../kdeconnect/client.ts";
import { completeSetup, createHarness, type Client, type Harness } from "../test/harness.ts";

// 8단계 통합 테스트 🔒: /api/kdeconnect 재인증 경계, 주소 검증, 상태, 알림 카테고리 등록

const PHONE = "desk_e2e_fake_phone_00000000000001";

function fake() {
  const pairs: PairAction[] = [];
  const addresses: string[][] = [];
  const status: KdeBridgeStatus = {
    daemon: true,
    selfId: "self",
    name: "desk",
    addresses: [],
    devices: [
      {
        id: PHONE,
        name: "테스트 폰",
        type: "phone",
        reachable: true,
        paired: false,
        pairState: "requestedByPeer",
        verificationKey: "ABCD1234",
        addresses: [],
        battery: null,
        plugins: [],
      },
    ],
  };
  const client: KdeconnectClient = {
    health: () => Promise.resolve({ ok: true as const }),
    status: () => Promise.resolve(status),
    setAddresses: (a) => {
      addresses.push(a);
      return Promise.resolve();
    },
    setName: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
    pair: (_id, action) => {
      pairs.push(action);
      return Promise.resolve();
    },
    ping: () => Promise.resolve(),
    notifications: () => Promise.resolve([]),
    dismiss: () => Promise.resolve(),
    share: () => Promise.resolve({ name: "a", size: 1 }),
    sendClipboard: () => Promise.resolve(),
    contacts: () => Promise.resolve({ vcards: [], stale: false }),
    smsConversations: () => Promise.resolve([]),
    smsThread: () => Promise.resolve([]),
    sendSms: () => Promise.resolve(),
    events: () => () => undefined,
  };
  return { client, pairs, addresses };
}

describe.skipIf(TEST_DATABASE_URL === undefined)("kdeconnect API", () => {
  let h: Harness;
  let client: Client;
  let f: ReturnType<typeof fake>;

  beforeEach(async () => {
    f = fake();
    h = await createHarness({ modules: [kdeconnectModule], kdeconnectClient: f.client });
    ({ client } = await completeSetup(h));
  });
  afterEach(async () => {
    h.core.kdeconnect.stop();
    await h.close();
  });
  const reauth = (on: boolean) =>
    h.core.db.update(schema.sessions).set({ reauthAt: on ? new Date() : null });

  it("상태: 기기와 확인 코드를 돌려준다", async () => {
    const r = await client.json<{
      configured: boolean;
      devices: Array<{ verificationKey: string }>;
    }>("GET", "/api/kdeconnect/status");
    expect(r.status).toBe(200);
    expect(r.body.configured).toBe(true);
    expect(r.body.devices[0]?.verificationKey).toBe("ABCD1234");
  });

  it("주소 등록과 페어링 요청/수락은 재인증이 필요하다. 거절은 바로 된다", async () => {
    await reauth(false);
    expect(
      (await client.req("PUT", "/api/kdeconnect/addresses", { addresses: ["100.64.1.2"] })).status,
    ).toBe(403);
    expect((await client.req("POST", `/api/kdeconnect/devices/${PHONE}/accept`)).status).toBe(403);
    expect((await client.req("POST", `/api/kdeconnect/devices/${PHONE}/pair`)).status).toBe(403);
    expect(f.pairs).toEqual([]);
    expect((await client.req("POST", `/api/kdeconnect/devices/${PHONE}/reject`)).status).toBe(200);
    expect(f.pairs).toEqual(["reject"]);
    await reauth(true);
    expect((await client.req("POST", `/api/kdeconnect/devices/${PHONE}/accept`)).status).toBe(200);
    expect(f.pairs).toEqual(["reject", "accept"]);
  });

  it("공인 IP/호스트명은 등록하지 않는다", async () => {
    await reauth(true);
    for (const bad of ["8.8.8.8", "phone.example.com", "127.0.0.1"])
      expect([
        bad,
        (await client.req("PUT", "/api/kdeconnect/addresses", { addresses: [bad] })).status,
      ]).toEqual([bad, 400]);
    expect(
      (await client.req("PUT", "/api/kdeconnect/addresses", { addresses: ["100.64.1.2"] })).status,
    ).toBe(200);
    expect(f.addresses).toEqual([["100.64.1.2"]]);
  });

  it("문자: 번호가 아닌 받는 사람과 빈 본문은 400", async () => {
    for (const body of [
      { addresses: ["not a number"], text: "x" },
      { addresses: ["010-1234-5678"], text: "" },
      { addresses: [], text: "x" },
    ])
      expect((await client.req("POST", `/api/kdeconnect/devices/${PHONE}/sms`, body)).status).toBe(
        400,
      );
  });

  it("기기 ID 형식이 틀리면 400", async () => {
    expect((await client.req("POST", "/api/kdeconnect/devices/bad!id/ping")).status).toBe(400);
  });

  it("알림 카테고리가 등록되어 있다", () => {
    const ids = h.core.notifications.categories().map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining(["kdeconnect.phone", "kdeconnect.pairing", "kdeconnect.file"]),
    );
  });
});
