import { schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetPassword } from "../cli/reset-password.ts";
import {
  authResponse,
  completeSetup,
  createHarness,
  PASSWORD,
  regResponse,
  type Harness,
} from "../test/harness.ts";

describe.skipIf(TEST_DATABASE_URL === undefined)("인증/세션 API (T1.15~T1.27)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  const login = async (client = h.client(), password = PASSWORD) => {
    const r = await client.json("POST", "/api/auth/login/password", { password });
    return { client, r };
  };

  it("로그인 전에는 모든 API가 401, 로그인 경로와 공개 경로만 열린다", async () => {
    await completeSetup(h);
    const anon = h.client();
    for (const p of [
      "/api/auth/me",
      "/api/modules",
      "/api/notifications",
      "/api/settings/shell",
      "/api/audit",
      "/api/auth/sessions",
    ]) {
      const r = await anon.json("GET", p);
      expect.soft(r.status).toBe(401);
      expect(r.body).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    }
    expect((await anon.json("GET", "/api/system/status")).status).toBe(200);
    expect((await anon.json("GET", "/api/health")).status).toBe(200);
  });

  it("패스워드 로그인: 세션 쿠키는 HttpOnly + SameSite=Strict (+ localhost에서 Secure), DB에는 토큰 원문이 없다", async () => {
    await completeSetup(h);
    const { client, r } = await login();
    expect(r.body).toEqual({ status: "ok" });
    const sc = client.lastSetCookies.find((s) => s.startsWith("desk_session="));
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Strict/i);
    expect(sc).toMatch(/Secure/i);
    const token = client.cookies.get("desk_session") ?? "";
    const rows = await h.tdb.db.select().from(schema.sessions);
    expect(rows.some((row) => row.id === token)).toBe(false);
    expect((await client.json("GET", "/api/auth/me")).status).toBe(200);
  });

  it("평문 HTTP LAN 접속에서는 Secure를 끈다 (브라우저가 저장하지 않으므로)", async () => {
    await completeSetup(h);
    const lan = h.client({ ip: "192.168.0.9", origin: "http://192.168.0.2:8080" });
    await lan.json(
      "POST",
      "/api/auth/login/password",
      { password: PASSWORD },
      { host: "192.168.0.2:8080" },
    );
    const sc = lan.lastSetCookies.find((s) => s.startsWith("desk_session=")) ?? "";
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).not.toMatch(/;\s*Secure/i);
  });

  it("틀린 패스워드: 401, 감사 로그, 누적되면 잠금(429)과 보안 알림", async () => {
    const { client: owner } = await completeSetup(h);
    const attacker = h.client({ ip: "10.9.9.9" });
    for (let i = 0; i < 5; i++) {
      const r = await attacker.json("POST", "/api/auth/login/password", {
        password: `wrong-password-${i}`,
      });
      expect(r.status).toBe(401);
    }
    const locked = await attacker.json("POST", "/api/auth/login/password", { password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body).toMatchObject({ error: { code: "RATE_LIMITED" } });

    // 계정 단위로도 막는다: IP가 바뀌어도 잠김
    const other = h.client({ ip: "10.9.9.10" });
    expect(
      (await other.json("POST", "/api/auth/login/password", { password: PASSWORD })).status,
    ).toBe(429);

    const audit = await owner.json<{ items: Array<{ action: string; success: boolean }> }>(
      "GET",
      "/api/audit?action=auth.login",
    );
    expect(audit.body.items.filter((i) => !i.success)).toHaveLength(5);
    const notes = await owner.json<{ items: Array<{ category: string }> }>(
      "GET",
      "/api/notifications",
    );
    expect(notes.body.items.some((n) => n.category === "security.login_failed")).toBe(true);
  });

  it("다른 출처(Origin)의 상태 변경 요청을 막는다", async () => {
    await completeSetup(h);
    const evil = h.client({ origin: "https://evil.example" });
    const r = await evil.json("POST", "/api/auth/login/password", { password: PASSWORD });
    expect(r.status).toBe(403);
    const noOrigin = await h
      .client()
      .req("POST", "/api/auth/login/password", { password: PASSWORD }, { origin: "" });
    expect(noOrigin.status).toBe(403);
  });

  it("보안 헤더가 붙는다", async () => {
    const res = await h.client().req("GET", "/api/system/status");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("IP allowlist: 사설망 밖은 403, 설정으로 바꿀 수 있고 자신을 잠그는 값은 거부", async () => {
    const { client } = await completeSetup(h);
    const outside = h.client({ ip: "8.8.8.8" });
    const r = await outside.json("GET", "/api/system/status");
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: { code: "FORBIDDEN" } });

    const lockout = await client.json("PUT", "/api/settings/security", {
      values: { ipAllowlist: ["203.0.113.0/24"] },
    });
    expect(lockout.status).toBe(400);
    const ok = await client.json("PUT", "/api/settings/security", {
      values: { ipAllowlist: ["127.0.0.1/32", "8.8.8.0/24"] },
    });
    expect(ok.status).toBe(200);
    expect((await outside.json("GET", "/api/system/status")).status).toBe(200);
    expect((await h.client({ ip: "192.168.1.1" }).json("GET", "/api/system/status")).status).toBe(
      403,
    );
  });

  it("재인증(step-up): 시간이 지나면 REAUTH_REQUIRED, 패스워드로 다시 확인하면 통과", async () => {
    const { client } = await completeSetup(h);
    // 로그인 직후는 재인증된 상태
    expect((await client.json("POST", "/api/auth/recovery-codes")).status).toBe(200);
    await h.tdb.db.update(schema.sessions).set({ reauthAt: new Date(Date.now() - 10 * 60_000) });
    const denied = await client.json("POST", "/api/auth/recovery-codes");
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });

    expect((await client.json("GET", "/api/auth/reauth/methods")).body).toMatchObject({
      passkey: false,
      password: true,
    });
    expect(
      (await client.json("POST", "/api/auth/reauth/password", { password: "nope-nope-nope" }))
        .status,
    ).toBe(401);
    const ok = await client.json<{ reauthValidUntil: string }>(
      "POST",
      "/api/auth/reauth/password",
      { password: PASSWORD },
    );
    expect(ok.status).toBe(200);
    expect(new Date(ok.body.reauthValidUntil).getTime()).toBeGreaterThan(Date.now());
    expect((await client.json("POST", "/api/auth/recovery-codes")).status).toBe(200);
  });

  it("패스키: 등록(재인증 필요) → 로그인 → 재인증, 틀린 서명 거부, 챌린지 재사용 거부", async () => {
    const { client } = await completeSetup(h);
    await client.json("POST", "/api/auth/passkeys/options");
    expect(
      (
        await client.json("POST", "/api/auth/passkeys/verify", {
          response: regResponse("pk-1", false),
        })
      ).status,
    ).toBe(400);
    await client.json("POST", "/api/auth/passkeys/options");
    expect(
      (
        await client.json("POST", "/api/auth/passkeys/verify", {
          response: regResponse("pk-1"),
          name: "폰",
        })
      ).status,
    ).toBe(200);

    const list = await client.json<{
      items: Array<{ id: string; name: string }>;
      currentRpId: string;
    }>("GET", "/api/auth/passkeys");
    expect(list.body.items).toHaveLength(1);
    expect(list.body.currentRpId).toBe("localhost");

    const fresh = h.client();
    expect((await fresh.json("GET", "/api/system/status")).body).toMatchObject({
      passkeyAvailable: true,
    });
    // 옵션 없이 검증하면 거부
    expect(
      (
        await fresh.json("POST", "/api/auth/login/passkey/verify", {
          response: authResponse("pk-1"),
        })
      ).status,
    ).toBe(400);
    await fresh.json("POST", "/api/auth/login/passkey/options");
    expect(
      (
        await fresh.json("POST", "/api/auth/login/passkey/verify", {
          response: authResponse("pk-1", false),
        })
      ).status,
    ).toBe(401);
    await fresh.json("POST", "/api/auth/login/passkey/options");
    expect(
      (
        await fresh.json("POST", "/api/auth/login/passkey/verify", {
          response: authResponse("unknown"),
        })
      ).status,
    ).toBe(401);
    await fresh.json("POST", "/api/auth/login/passkey/options");
    const ok = await fresh.json("POST", "/api/auth/login/passkey/verify", {
      response: authResponse("pk-1"),
    });
    expect(ok.body).toEqual({ status: "ok" });
    expect((await fresh.json("GET", "/api/auth/me")).status).toBe(200);
    const cred = await h.tdb.db.query.credentials.findFirst({
      where: (c, { eq }) => eq(c.credentialId, "pk-1"),
    });
    expect(cred?.counter).toBe(1);

    await h.tdb.db.update(schema.sessions).set({ reauthAt: null });
    await fresh.json("POST", "/api/auth/reauth/passkey/options");
    expect(
      (
        await fresh.json("POST", "/api/auth/reauth/passkey/verify", {
          response: authResponse("pk-1"),
        })
      ).status,
    ).toBe(200);
  });

  it("로그인 정책 password_and_passkey: 패스워드 다음에 패스키가 필요하다", async () => {
    const { client } = await completeSetup(h);
    expect(
      (await client.json("PUT", "/api/auth/policy", { loginPolicy: "password_and_passkey" }))
        .status,
    ).toBe(409);
    await client.json("POST", "/api/auth/passkeys/options");
    await client.json("POST", "/api/auth/passkeys/verify", { response: regResponse("pk-9") });
    expect(
      (await client.json("PUT", "/api/auth/policy", { loginPolicy: "password_and_passkey" }))
        .status,
    ).toBe(200);

    // 패스키만으로는 안 된다
    const pkOnly = h.client();
    await pkOnly.json("POST", "/api/auth/login/passkey/options");
    expect(
      (
        await pkOnly.json("POST", "/api/auth/login/passkey/verify", {
          response: authResponse("pk-9"),
        })
      ).status,
    ).toBe(401);

    const c = h.client();
    const step1 = await c.json("POST", "/api/auth/login/password", { password: PASSWORD });
    expect(step1.body).toEqual({ status: "passkey_required" });
    expect((await c.json("GET", "/api/auth/me")).status).toBe(401);
    await c.json("POST", "/api/auth/login/passkey/options");
    expect(
      (await c.json("POST", "/api/auth/login/passkey/verify", { response: authResponse("pk-9") }))
        .body,
    ).toEqual({ status: "ok" });

    // 마지막 패스키는 지울 수 없다
    const list = await client.json<{ items: Array<{ id: string }> }>("GET", "/api/auth/passkeys");
    expect(
      (await client.json("DELETE", `/api/auth/passkeys/${list.body.items[0]?.id}`)).status,
    ).toBe(409);
  });

  it("복구 코드 로그인: 1회만 쓸 수 있고 알림이 간다", async () => {
    const { client, codes } = await completeSetup(h);
    const code = codes[0] ?? "";
    const c = h.client();
    expect((await c.json("POST", "/api/auth/login/recovery", { code: "AAAAA-BBBBB" })).status).toBe(
      401,
    );
    const ok = await c.json("POST", "/api/auth/login/recovery", {
      code: code.toLowerCase().replace("-", " "),
    });
    expect(ok.body).toMatchObject({ status: "ok", remaining: 9 });
    expect((await h.client().json("POST", "/api/auth/login/recovery", { code })).status).toBe(401);
    const notes = await client.json<{ items: Array<{ category: string }> }>(
      "GET",
      "/api/notifications",
    );
    expect(notes.body.items.some((n) => n.category === "security.recovery_used")).toBe(true);
  });

  it("기기 목록과 원격 로그아웃", async () => {
    const { client } = await completeSetup(h);
    const { client: phone } = await login(h.client({ ip: "192.168.0.77" }));
    const list = await client.json<{ items: Array<{ id: string; current: boolean; ip: string }> }>(
      "GET",
      "/api/auth/sessions",
    );
    expect(list.body.items).toHaveLength(2);
    const phoneSession = list.body.items.find((s) => !s.current);
    expect(phoneSession?.ip).toBe("192.168.0.77");
    expect((await client.json("DELETE", `/api/auth/sessions/${phoneSession?.id}`)).status).toBe(
      200,
    );
    expect((await phone.json("GET", "/api/auth/me")).status).toBe(401);

    await login(h.client());
    expect((await client.json("POST", "/api/auth/sessions/revoke-others")).body).toEqual({
      revoked: 1,
    });
    await client.json("POST", "/api/auth/logout");
    expect((await client.json("GET", "/api/auth/me")).status).toBe(401);
  });

  it("CLI reset-password: 정책 검사, 패스워드 교체, 모든 세션 종료", async () => {
    const { client } = await completeSetup(h);
    await expect(resetPassword(h.tdb.db, "short")).rejects.toThrow(/12/);
    const res = await resetPassword(h.tdb.db, "brand new password 2026");
    expect(res.revokedSessions).toBe(1);
    expect((await client.json("GET", "/api/auth/me")).status).toBe(401);
    expect((await login(h.client(), PASSWORD)).r.status).toBe(401);
    expect((await login(h.client(), "brand new password 2026")).r.status).toBe(200);
  });
});
