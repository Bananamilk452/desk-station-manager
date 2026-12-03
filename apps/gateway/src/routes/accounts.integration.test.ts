import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { serverModule as accountsModule } from "@desk/module-accounts/server";
import { schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { AccountAuthError } from "@desk/module-sdk/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OAUTH_ENDPOINTS, pkceChallenge } from "../accounts/oauth.ts";
import {
  completeSetup,
  createHarness,
  PASSWORD,
  type Client,
  type Harness,
} from "../test/harness.ts";

// 🔒 연결된 계정 (T3.1~T3.8) + DAV 앱 비밀번호/프록시 (T3.11, T3.12) 통합 테스트

const PUBLIC = "https://desk.example.com";

function json(b: unknown, status = 200) {
  return new Response(JSON.stringify(b), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function basic(user: string, pass: string) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

/** 가짜 Google (토큰 엔드포인트 + userinfo) */
function fakeGoogle() {
  const state = {
    challenge: "",
    refreshMode: "ok" as "ok" | "invalid_grant" | "down",
    refreshCount: 0,
    issued: 0,
    lastTokenBody: new URLSearchParams(),
  };
  const fetchFn = async (input: string, init?: RequestInit): Promise<Response> => {
    if (input === DEFAULT_OAUTH_ENDPOINTS.googleTokenUrl) {
      const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      state.lastTokenBody = body;
      if (body.get("client_secret") !== "google-client-secret")
        return json({ error: "invalid_client" }, 401);
      if (body.get("grant_type") === "authorization_code") {
        if (body.get("code") !== "good-code") return json({ error: "invalid_grant" }, 400);
        if (pkceChallenge(body.get("code_verifier") ?? "") !== state.challenge)
          return json({ error: "invalid_grant", error_description: "PKCE" }, 400);
        state.issued++;
        return json({
          access_token: `access-${state.issued}`,
          refresh_token: "refresh-token-secret-1",
          expires_in: 3600,
          scope: "openid email https://www.googleapis.com/auth/calendar",
          token_type: "Bearer",
        });
      }
      state.refreshCount++;
      if (state.refreshMode === "invalid_grant")
        return json(
          { error: "invalid_grant", error_description: "Token has been expired or revoked." },
          400,
        );
      if (state.refreshMode === "down") return json({}, 503);
      state.issued++;
      return json({ access_token: `access-${state.issued}`, expires_in: 3600 });
    }
    if (input === DEFAULT_OAUTH_ENDPOINTS.googleUserinfoUrl) {
      return json({ email: "owner@gmail.com", name: "Owner" });
    }
    return json({ error: "unexpected" }, 404);
  };
  return { state, fetchFn };
}

let h: Harness;
let client: Client;
let google: ReturnType<typeof fakeGoogle>;

async function reauth() {
  await client.json("POST", "/api/auth/reauth/password", { password: PASSWORD });
}

describe.skipIf(TEST_DATABASE_URL === undefined)("accounts", () => {
  beforeEach(async () => {
    google = fakeGoogle();
    h = await createHarness({
      modules: [accountsModule],
      fetchFn: google.fetchFn,
      publicOrigin: PUBLIC,
    });
    ({ client } = await completeSetup(h));
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
  });
  afterEach(async () => {
    await h.close();
  });

  it("계정 변경은 재인증이 필요하다 (T3.8)", async () => {
    const r1 = await client.json("PUT", "/api/accounts/oauth-clients/google", {
      clientId: "google-client-id.apps.googleusercontent.com",
      clientSecret: "google-client-secret",
    });
    expect(r1.status).toBe(403);
    expect(r1.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    const r2 = await client.json("POST", "/api/accounts/oauth/start", {
      provider: "google",
      services: ["calendar"],
    });
    expect(r2.status).toBe(403);
  });

  it("OAuth 흐름: 클라이언트 등록 → start → complete → 토큰 갱신 → invalid_grant면 재동의 알림 (T3.2~T3.5)", async () => {
    await reauth();
    expect(
      (
        await client.json("PUT", "/api/accounts/oauth-clients/google", {
          clientId: "google-client-id.apps.googleusercontent.com",
          clientSecret: "google-client-secret",
        })
      ).status,
    ).toBe(200);

    const overview = await client.json<{
      oauth: { available: boolean; redirectUri: string; clients: unknown[] };
    }>("GET", "/api/accounts");
    expect(overview.body.oauth.available).toBe(true);
    expect(overview.body.oauth.redirectUri).toBe(`${PUBLIC}/oauth/callback`);
    // 클라이언트 secret은 응답에 없다
    expect(JSON.stringify(overview.body)).not.toContain("google-client-secret");

    const start = await client.json<{ url: string }>("POST", "/api/accounts/oauth/start", {
      provider: "google",
      services: ["calendar", "mail"],
    });
    expect(start.status).toBe(200);
    const url = new URL(start.body.url);
    expect(url.searchParams.get("redirect_uri")).toBe(`${PUBLIC}/oauth/callback`);
    google.state.challenge = url.searchParams.get("code_challenge") ?? "";
    const state = url.searchParams.get("state") ?? "";

    // 다른 세션은 state를 쓸 수 없다 (그리고 state는 소모된다)
    const other = h.client();
    await other.json("POST", "/api/auth/login/password", { password: PASSWORD });
    const stolen = await other.json("POST", "/api/accounts/oauth/complete", {
      state,
      code: "good-code",
    });
    expect(stolen.status).toBe(400);
    const again = await client.json("POST", "/api/accounts/oauth/complete", {
      state,
      code: "good-code",
    });
    expect(again.status).toBe(400);

    // 새로 시작해서 정상 완료
    const start2 = await client.json<{ url: string }>("POST", "/api/accounts/oauth/start", {
      provider: "google",
      services: ["calendar", "mail"],
    });
    const url2 = new URL(start2.body.url);
    google.state.challenge = url2.searchParams.get("code_challenge") ?? "";
    const done = await client.json<{
      account: { id: string; services: string[]; identity: string };
    }>("POST", "/api/accounts/oauth/complete", {
      state: url2.searchParams.get("state"),
      code: "good-code",
    });
    expect(done.status).toBe(200);
    // Gmail scope는 허용되지 않았으므로 calendar만
    expect(done.body.account.services).toEqual(["calendar"]);
    expect(done.body.account.identity).toBe("owner@gmail.com");
    expect(JSON.stringify(done.body)).not.toMatch(/access-|refresh-token/);
    const id = done.body.account.id;

    // 토큰은 secrets에 암호화되어 있다 (평문 저장 아님)
    const secretRows = await h.core.db.select().from(schema.secrets);
    const tokenRow = secretRows.find((r) => r.key === `accounts.token:${id}`);
    expect(tokenRow).toBeDefined();
    expect(tokenRow?.ciphertext).not.toContain("refresh-token-secret-1");

    // 모듈 API: 캐시된 토큰 → 강제 갱신
    const api = h.core.accounts.moduleApi();
    expect(await api.getAccessToken(id)).toBe("access-1");
    expect(google.state.refreshCount).toBe(0);
    expect(await h.core.accounts.getAccessToken(id, { force: true })).toBe("access-2");
    expect(google.state.lastTokenBody.get("refresh_token")).toBe("refresh-token-secret-1");

    // 동시 갱신은 하나로 합친다
    const before = google.state.refreshCount;
    await Promise.all([
      h.core.accounts.getAccessToken(id, { force: true }),
      h.core.accounts.getAccessToken(id, { force: true }),
    ]);
    expect(google.state.refreshCount).toBe(before + 1);

    // 일시 장애는 재동의가 아니다
    google.state.refreshMode = "down";
    await expect(h.core.accounts.getAccessToken(id, { force: true })).rejects.toThrow(
      "토큰 요청 실패",
    );
    expect((await api.get(id))?.status).toBe("error");

    // invalid_grant → reauth 상태 + accounts.reauth 알림 (T3.5)
    google.state.refreshMode = "invalid_grant";
    await expect(h.core.accounts.checkAll()).resolves.toBeUndefined();
    const acc = await api.get(id);
    expect(acc?.status).toBe("reauth");
    await expect(api.getAccessToken(id)).rejects.toBeInstanceOf(AccountAuthError);
    const notes = await client.json<{ items: Array<{ category: string; link: string }> }>(
      "GET",
      "/api/notifications",
    );
    const reauthNote = notes.body.items.find((n) => n.category === "accounts.reauth");
    expect(reauthNote?.link).toBe(`/app/accounts?id=${id}`);

    // 같은 계정으로 다시 연결하면 기존 계정을 갱신한다
    google.state.refreshMode = "ok";
    const start3 = await client.json<{ url: string }>("POST", "/api/accounts/oauth/start", {
      provider: "google",
      services: ["calendar"],
      accountId: id,
    });
    const url3 = new URL(start3.body.url);
    expect(url3.searchParams.get("login_hint")).toBe("owner@gmail.com");
    google.state.challenge = url3.searchParams.get("code_challenge") ?? "";
    const re = await client.json<{ reconnected: boolean; account: { id: string; status: string } }>(
      "POST",
      "/api/accounts/oauth/complete",
      { state: url3.searchParams.get("state"), code: "good-code" },
    );
    expect(re.body.reconnected).toBe(true);
    expect(re.body.account).toMatchObject({ id, status: "ok" });

    // 감사 로그에 시크릿이 없다
    const audit = await h.core.db.select().from(schema.auditLog);
    expect(JSON.stringify(audit)).not.toMatch(
      /google-client-secret|refresh-token-secret|access-\d/,
    );
  });

  it("HTTPS가 아니면 OAuth를 시작할 수 없다 (T3.7)", async () => {
    await h.close();
    h = await createHarness({
      modules: [accountsModule],
      fetchFn: google.fetchFn,
      publicOrigin: "http://192.168.0.5:8080",
    });
    ({ client } = await completeSetup(h));
    await client.json("PUT", "/api/accounts/oauth-clients/google", {
      clientId: "google-client-id.apps.googleusercontent.com",
      clientSecret: "google-client-secret",
    });
    const ov = await client.json<{ oauth: { available: boolean; reason: string } }>(
      "GET",
      "/api/accounts",
    );
    expect(ov.body.oauth.available).toBe(false);
    expect(ov.body.oauth.reason).toContain("HTTPS");
    const start = await client.json("POST", "/api/accounts/oauth/start", {
      provider: "google",
      services: ["calendar"],
    });
    expect(start.status).toBe(400);
  });

  it("자격증명 계정: 만들기/수정/지우기, 시크릿은 응답에 없다 (T3.6)", async () => {
    await reauth();
    const created = await client.json<{
      account: { id: string; services: string[]; identity: string };
    }>("POST", "/api/accounts", {
      kind: "dav",
      label: "Nextcloud",
      config: {
        username: "me",
        url: "https://cloud.example.com/remote.php/dav/",
        calendar: true,
        contacts: true,
      },
      password: "dav-secret-password",
    });
    expect(created.status).toBe(200);
    expect(created.body.account.services).toEqual(["calendar", "contacts"]);
    const id = created.body.account.id;
    const list = await client.json("GET", "/api/accounts");
    expect(JSON.stringify(list.body)).not.toContain("dav-secret-password");
    expect(await h.core.accounts.getCredentials(id)).toEqual({
      kind: "dav",
      username: "me",
      password: "dav-secret-password",
    });

    // 비밀번호를 비워 보내면 유지
    const patched = await client.json<{ account: { label: string } }>(
      "PATCH",
      `/api/accounts/${id}`,
      {
        label: "내 클라우드",
        config: {
          username: "me",
          url: "https://cloud.example.com/dav/",
          calendar: true,
          contacts: false,
        },
      },
    );
    expect(patched.body.account.label).toBe("내 클라우드");
    expect((await h.core.accounts.getCredentials(id))?.kind).toBe("dav");
    expect((await h.core.accounts.get(id))?.services).toEqual(["calendar"]);

    // URL에 자격증명을 넣으면 거부
    const bad = await client.json("POST", "/api/accounts", {
      kind: "dav",
      label: "x",
      config: {
        username: "me",
        url: "https://me:pw@cloud.example.com/",
        calendar: true,
        contacts: false,
      },
      password: "x",
    });
    expect(bad.status).toBe(400);

    const del = await client.json("DELETE", `/api/accounts/${id}`);
    expect(del.status).toBe(200);
    expect(await h.core.accounts.getCredentials(id)).toBeNull();
    const secretsLeft = await h.core.secrets.listKeys(`accounts.cred:${id}`);
    expect(secretsLeft).toEqual([]);
  });
});

/** 가짜 Radicale: 받은 요청을 기록한다 */
let radicale: Server;
let radicaleUrl = "";
const radicaleSeen: Array<{ method: string; url: string; headers: IncomingHttpHeaders }> = [];

describe.skipIf(TEST_DATABASE_URL === undefined)("DAV 앱 비밀번호 + /dav 프록시", () => {
  beforeAll(async () => {
    radicale = createServer((req, res) => {
      radicaleSeen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
      req.resume();
      req.on("end", () => {
        res.writeHead(207, { "content-type": "application/xml", "set-cookie": "x=1" });
        res.end("<multistatus xmlns='DAV:'/>");
      });
    });
    await new Promise<void>((r) => radicale.listen(0, "127.0.0.1", r));
    const a = radicale.address();
    radicaleUrl = `http://127.0.0.1:${typeof a === "object" && a !== null ? a.port : 0}`;
  });
  afterAll(async () => {
    await new Promise((r) => radicale.close(r));
  });
  beforeEach(async () => {
    radicaleSeen.length = 0;
    h = await createHarness({ modules: [accountsModule], radicaleUrl, publicOrigin: PUBLIC });
    ({ client } = await completeSetup(h));
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
  });
  afterEach(async () => {
    await h.close();
  });

  it("발급/폐기는 재인증 필요, 원문은 한 번만, 해시만 저장", async () => {
    expect((await client.json("POST", "/api/dav/passwords", { name: "폰" })).status).toBe(403);
    await reauth();
    const created = await client.json<{ password: string; item: { id: string } }>(
      "POST",
      "/api/dav/passwords",
      {
        name: "폰",
      },
    );
    expect(created.status).toBe(200);
    expect(created.body.password).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/);
    const ov = await client.json<{ url: string; username: string; items: unknown[] }>(
      "GET",
      "/api/dav",
    );
    expect(ov.body.url).toBe(`${PUBLIC}/dav/`);
    expect(ov.body.username).toBe("desk");
    expect(JSON.stringify(ov.body)).not.toContain(created.body.password);
    const rows = await h.core.db.select().from(schema.davAppPasswords);
    expect(JSON.stringify(rows)).not.toContain(created.body.password);
  });

  it("앱 비밀번호로만 프록시를 통과하고, 위조 헤더는 버린다", async () => {
    await reauth();
    const { body } = await client.json<{ password: string; item: { id: string } }>(
      "POST",
      "/api/dav/passwords",
      {
        name: "폰",
      },
    );

    // 인증 없음 → 401 + WWW-Authenticate
    const anon = await h.app.request("http://localhost:8080/dav/desk/", { method: "PROPFIND" });
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).toContain("Basic");

    // 메인 패스워드는 DAV에서 통하지 않는다
    const main = await h.app.request("http://localhost:8080/dav/desk/", {
      method: "PROPFIND",
      headers: { authorization: basic("desk", PASSWORD) },
    });
    expect(main.status).toBe(401);
    expect(radicaleSeen).toHaveLength(0);

    // 앱 비밀번호 (대문자/하이픈 없이 입력해도 통과)
    const ok = await h.app.request("http://localhost:8080/dav/desk/calendar/", {
      method: "PROPFIND",
      headers: {
        authorization: basic("desk", body.password.toUpperCase().replaceAll("-", "")),
        depth: "1",
        "x-remote-user": "admin",
        "x-script-name": "/evil",
        cookie: "desk_session=abc",
      },
      body: "<propfind xmlns='DAV:'/>",
    });
    expect(ok.status).toBe(207);
    expect(ok.headers.get("set-cookie")).toBeNull();
    const seen = radicaleSeen.at(-1);
    expect(seen?.method).toBe("PROPFIND");
    expect(seen?.url).toBe("/desk/calendar/");
    expect(seen?.headers["x-remote-user"]).toBe("desk");
    expect(seen?.headers["x-script-name"]).toBe("/dav");
    expect(seen?.headers["authorization"]).toBeUndefined();
    expect(seen?.headers["cookie"]).toBeUndefined();
    expect(seen?.headers["depth"]).toBe("1");

    // 다른 사용자 경로는 프록시하지 않는다
    const other = await h.app.request("http://localhost:8080/dav/admin/", {
      method: "PROPFIND",
      headers: { authorization: basic("desk", body.password) },
    });
    expect(other.status).toBe(404);

    // .well-known
    const wk = await h.app.request("http://localhost:8080/.well-known/caldav");
    expect(wk.status).toBe(301);
    expect(wk.headers.get("location")).toBe("/dav/");

    // 폐기하면 바로 막힌다
    await client.json("DELETE", `/api/dav/passwords/${body.item.id}`);
    const revoked = await h.app.request("http://localhost:8080/dav/desk/", {
      method: "PROPFIND",
      headers: { authorization: basic("desk", body.password) },
    });
    expect(revoked.status).toBe(401);
  });

  it("실패가 이어지면 잠긴다 (브루트포스 방어)", async () => {
    let last = 0;
    for (let i = 0; i < 8; i++) {
      const r = await h.app.request("http://localhost:8080/dav/desk/", {
        method: "PROPFIND",
        headers: {
          authorization: basic("desk", "aaaaa-bbbbb-ccccc-ddddd"),
          "x-forwarded-for": "10.0.0.9",
        },
      });
      last = r.status;
    }
    expect(last).toBe(429);
  });
});
