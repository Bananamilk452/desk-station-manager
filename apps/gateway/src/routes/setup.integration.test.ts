import { TEST_DATABASE_URL } from "@desk/db/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, PASSWORD, regResponse, type Harness } from "../test/harness.ts";

describe.skipIf(TEST_DATABASE_URL === undefined)("설치 마법사 API (T1.6~T1.14)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it("설치 전에는 다른 API가 SETUP_REQUIRED, 공개 상태 API는 열려 있다", async () => {
    const c = h.client();
    const status = await c.json("GET", "/api/system/status");
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ installed: false, secureContext: true });
    expect((await c.json("GET", "/api/auth/me")).body).toMatchObject({
      error: { code: "SETUP_REQUIRED" },
    });
    expect((await c.json("GET", "/api/notifications")).status).toBe(409);
  });

  it("설정 토큰 없이는 마법사 단계를 진행할 수 없다", async () => {
    const c = h.client();
    expect((await c.json("GET", "/api/setup/state")).status).toBe(401);
    expect((await c.json("POST", "/api/setup/password", { password: PASSWORD })).status).toBe(401);
    const wrong = await c.json("POST", "/api/setup/token", { token: "wrong-token-value" });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("토큰 추측을 반복하면 막는다 (지수 백오프)", async () => {
    const c = h.client({ ip: "192.168.0.50" });
    for (let i = 0; i < 5; i++) await c.json("POST", "/api/setup/token", { token: `guess-${i}` });
    const blocked = await c.json("POST", "/api/setup/token", { token: h.setupToken });
    expect(blocked.status).toBe(429);
  });

  it("전체 흐름: 토큰 → 기본 정보 → 패스워드 → 패스키 → 복구 코드 → 완료 → 잠금", async () => {
    const c = h.client();
    const tok = await c.json("POST", "/api/setup/token", { token: h.setupToken });
    expect(tok.status).toBe(200);
    // 설정 쿠키: HttpOnly, SameSite=Strict
    expect(c.lastSetCookies.join(";")).toMatch(/desk_setup=.*HttpOnly.*SameSite=Strict/i);

    const state = await c.json<{ httpsCheck: { secureContext: boolean; https: boolean } }>(
      "GET",
      "/api/setup/state",
    );
    expect(state.body.httpsCheck).toMatchObject({ https: false, secureContext: true });

    const badTz = await c.json("PUT", "/api/setup/basics", {
      locale: "ko",
      timezone: "Mars/Base",
      publicOrigin: null,
    });
    expect(badTz.status).toBe(400);
    const badOrigin = await c.json("PUT", "/api/setup/basics", {
      locale: "ko",
      timezone: "Asia/Seoul",
      publicOrigin: "https://x.com/path",
    });
    expect(badOrigin.status).toBe(400);
    const basics = await c.json("PUT", "/api/setup/basics", {
      locale: "en",
      timezone: "Europe/Berlin",
      publicOrigin: "https://Desk.Example.com",
    });
    expect(basics.body).toMatchObject({
      basics: { locale: "en", timezone: "Europe/Berlin", publicOrigin: "https://desk.example.com" },
    });
    // 이후 테스트에서 localhost로 패스키를 등록하기 위해 공개 주소를 비운다.
    await c.json("PUT", "/api/setup/basics", {
      locale: "ko",
      timezone: "Asia/Seoul",
      publicOrigin: null,
    });

    // 완료는 패스워드와 복구 코드가 있어야 한다
    expect((await c.json("POST", "/api/setup/complete")).status).toBe(400);

    const weak = await c.json("POST", "/api/setup/password", { password: "short" });
    expect(weak.status).toBe(400);
    expect(weak.body).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    const pw = await c.json("POST", "/api/setup/password", { password: PASSWORD });
    expect(pw.body).toMatchObject({ passwordSet: true });

    const opts = await c.json<{ challenge: string; rp: { id: string } }>(
      "POST",
      "/api/setup/passkey/options",
    );
    expect(opts.body.rp.id).toBe("localhost");
    const pk = await c.json("POST", "/api/setup/passkey/verify", {
      response: regResponse("cred-1"),
      name: "노트북",
    });
    expect(pk.body).toMatchObject({ passkeyCount: 1 });
    // 챌린지는 1회용
    const replay = await c.json("POST", "/api/setup/passkey/verify", {
      response: regResponse("cred-2"),
    });
    expect(replay.status).toBe(400);

    const codes = await c.json<{ codes: string[] }>("POST", "/api/setup/recovery-codes");
    expect(codes.body.codes).toHaveLength(10);
    // 복구 코드는 해시로만 저장된다
    const stored = await h.tdb.db.query.recoveryCodes.findMany();
    expect(stored).toHaveLength(10);
    for (const r of stored) expect(codes.body.codes.join()).not.toContain(r.codeHash);
    expect(stored[0]?.codeHash.startsWith("$argon2id$")).toBe(true);

    const done = await c.json("POST", "/api/setup/complete");
    expect(done.status).toBe(200);
    expect(c.cookies.has("desk_session")).toBe(true);

    // 설치 후에는 /api/setup/*이 영구히 잠긴다
    for (const [m, p] of [
      ["POST", "/api/setup/token"],
      ["GET", "/api/setup/state"],
      ["POST", "/api/setup/password"],
      ["POST", "/api/setup/complete"],
    ] as const) {
      const r = await c.json(
        m,
        p,
        m === "POST" ? { token: h.setupToken, password: PASSWORD } : undefined,
      );
      expect(r.status, `${m} ${p}`).toBe(410);
      expect(r.body).toMatchObject({ error: { code: "SETUP_LOCKED" } });
    }
    expect(h.core.setupToken.active()).toBe(false);

    const me = await c.json("GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      passkeyCount: 1,
      owner: { loginPolicy: "passkey_or_password" },
    });

    const audit = await c.json<{ items: Array<{ action: string }> }>("GET", "/api/audit");
    expect(audit.body.items.map((i) => i.action)).toEqual(
      expect.arrayContaining([
        "setup.token",
        "setup.password",
        "setup.passkey",
        "setup.recovery_codes",
        "setup.complete",
      ]),
    );
  });

  it("평문 HTTP LAN 접속에서는 패스키 등록을 이유와 함께 거부한다", async () => {
    const c = h.client({ ip: "192.168.0.7" });
    await c.json("POST", "/api/setup/token", { token: h.setupToken });
    const r = await c.json("POST", "/api/setup/passkey/options", undefined, {
      host: "192.168.0.2:8080",
      origin: "http://192.168.0.2:8080",
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("HTTPS");
  });
});
