import { describe, expect, it } from "vitest";
import {
  authorizeUrl,
  createPkce,
  DEFAULT_OAUTH_ENDPOINTS,
  microsoftResourceScopes,
  OAuthTokenError,
  PendingAuthStore,
  pkceChallenge,
  postToken,
  scopesFor,
  servicesFromScopes,
  STATE_TTL_MS,
} from "./oauth.ts";
import { oauthAvailability } from "./service.ts";

// 🔒 OAuth (T3.3): PKCE, state 검증, scope, 토큰 응답 검증

const client = { clientId: "client-id-123", clientSecret: "client-secret-xyz", tenant: "common" };

describe("PKCE", () => {
  it("RFC 7636 부록 B 예시와 같은 challenge를 만든다", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
  it("verifier는 43자 이상 base64url이고 매번 다르다", () => {
    const a = createPkce();
    const b = createPkce();
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.challenge).toBe(pkceChallenge(a.verifier));
  });
});

describe("PendingAuthStore (state)", () => {
  const base = {
    provider: "google" as const,
    services: ["calendar" as const],
    accountId: null,
    verifier: "v",
    redirectUri: "https://desk.example.com/oauth/callback",
  };

  it("state는 1회용이다", () => {
    const s = new PendingAuthStore();
    const state = s.create({ ...base, sessionId: "s1" });
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.take(state, "s1")?.verifier).toBe("v");
    expect(s.take(state, "s1")).toBeNull();
  });

  it("다른 세션에서는 완료할 수 없고, 시도하면 state가 사라진다", () => {
    const s = new PendingAuthStore();
    const state = s.create({ ...base, sessionId: "s1" });
    expect(s.take(state, "attacker")).toBeNull();
    expect(s.take(state, "s1")).toBeNull();
  });

  it("10분이 지나면 만료된다", () => {
    let t = 1_000;
    const s = new PendingAuthStore(() => t);
    const state = s.create({ ...base, sessionId: "s1" });
    t += STATE_TTL_MS + 1;
    expect(s.take(state, "s1")).toBeNull();
  });

  it("모르는 state는 null", () => {
    expect(new PendingAuthStore().take("nope", "s1")).toBeNull();
  });

  it("쌓여도 20개까지만 둔다 (오래된 것부터 버림)", () => {
    const s = new PendingAuthStore();
    const first = s.create({ ...base, sessionId: "s1" });
    for (let i = 0; i < 25; i++) s.create({ ...base, sessionId: "s1" });
    expect(s.take(first, "s1")).toBeNull();
  });
});

describe("authorizeUrl / scopes", () => {
  it("Google: 여러 scope를 한 번에, offline + consent + PKCE S256", () => {
    const url = new URL(
      authorizeUrl({
        provider: "google",
        endpoints: DEFAULT_OAUTH_ENDPOINTS,
        client,
        redirectUri: "https://desk.example.com/oauth/callback",
        scopes: scopesFor("google", ["mail", "calendar", "contacts"]),
        state: "st",
        challenge: "ch",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const q = url.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toBe("ch");
    expect(q.get("state")).toBe("st");
    expect(q.get("access_type")).toBe("offline");
    expect(q.get("prompt")).toBe("consent");
    expect(q.get("scope")?.split(" ")).toEqual([
      "openid",
      "email",
      "profile",
      "https://mail.google.com/",
      "https://www.googleapis.com/auth/calendar",
      "https://www.googleapis.com/auth/contacts.readonly",
    ]);
    // 클라이언트 secret은 브라우저로 가는 URL에 절대 들어가지 않는다
    expect(url.toString()).not.toContain(client.clientSecret);
  });

  it("Microsoft: 테넌트 경로와 offline_access", () => {
    const url = new URL(
      authorizeUrl({
        provider: "microsoft",
        endpoints: DEFAULT_OAUTH_ENDPOINTS,
        client: { ...client, tenant: "consumers" },
        redirectUri: "https://desk.example.com/oauth/callback",
        scopes: scopesFor("microsoft", ["calendar"]),
        state: "st",
        challenge: "ch",
      }),
    );
    expect(url.pathname).toBe("/consumers/oauth2/v2.0/authorize");
    expect(url.searchParams.get("scope")).toContain("offline_access");
    expect(url.searchParams.get("scope")).toContain("Calendars.ReadWrite");
  });

  it("잘못된 테넌트 값은 common으로 바꾼다 (경로 주입 방지)", () => {
    const url = new URL(
      authorizeUrl({
        provider: "microsoft",
        endpoints: DEFAULT_OAUTH_ENDPOINTS,
        client: { ...client, tenant: "../evil" },
        redirectUri: "https://x/oauth/callback",
        scopes: [],
        state: "s",
        challenge: "c",
      }),
    );
    expect(url.pathname).toBe("/common/oauth2/v2.0/authorize");
  });

  it("허용된 scope로 기능을 정한다 (일부만 동의한 경우)", () => {
    expect(
      servicesFromScopes(
        "google",
        ["openid", "https://www.googleapis.com/auth/calendar"],
        ["mail", "calendar"],
      ),
    ).toEqual(["calendar"]);
    expect(
      servicesFromScopes(
        "google",
        ["https://mail.google.com/", "https://www.googleapis.com/auth/contacts.readonly"],
        ["mail", "contacts"],
      ),
    ).toEqual(["mail", "send", "contacts"]);
  });

  it("Microsoft 리소스별 scope", () => {
    expect(microsoftResourceScopes("outlook", ["mail"])).toContain(
      "https://outlook.office.com/IMAP.AccessAsUser.All",
    );
    expect(microsoftResourceScopes("graph", ["calendar"])).toContain("Calendars.ReadWrite");
    expect(microsoftResourceScopes("graph", ["mail"])).not.toContain("Calendars.ReadWrite");
  });
});

function ok(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("postToken", () => {
  it("form 인코딩으로 보내고 응답을 검증한다", async () => {
    let sent = "";
    const res = await postToken(
      (_url, init) => {
        sent = typeof init?.body === "string" ? init.body : "";
        return ok({ access_token: "at", expires_in: 3599, refresh_token: "rt", scope: "a b" });
      },
      "https://token",
      { grant_type: "refresh_token", refresh_token: "r&t=1" },
    );
    expect(res.access_token).toBe("at");
    expect(new URLSearchParams(sent).get("refresh_token")).toBe("r&t=1");
  });

  it("invalid_grant는 재동의 필요 에러", async () => {
    const err = await postToken(
      () =>
        ok(
          { error: "invalid_grant", error_description: "Token has been expired or revoked." },
          400,
        ),
      "https://token",
      {},
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthTokenError);
    expect(err instanceof OAuthTokenError && err.needsReauth).toBe(true);
  });

  it("5xx/네트워크 오류는 재동의가 아니다", async () => {
    const e1 = await postToken(() => ok({}, 503), "https://token", {}).catch((e: unknown) => e);
    expect(e1 instanceof OAuthTokenError && e1.needsReauth).toBe(false);
    const e2 = await postToken(() => Promise.reject(new Error("boom")), "https://token", {}).catch(
      (e: unknown) => e,
    );
    expect(e2 instanceof OAuthTokenError && e2.code).toBe("network");
  });

  it("access_token이 없는 응답은 거부한다", async () => {
    const err = await postToken(() => ok({ token_type: "Bearer" }), "https://token", {}).catch(
      (e: unknown) => e,
    );
    expect(err instanceof OAuthTokenError && err.code).toBe("invalid_response");
  });

  it("에러 메시지에 보낸 값(refresh token)이 들어가지 않는다", async () => {
    const err = await postToken(() => ok({ error: "invalid_grant" }, 400), "https://token", {
      refresh_token: "super-secret-refresh",
    }).catch((e: unknown) => e);
    expect(err instanceof Error ? err.message : "").not.toContain("super-secret-refresh");
  });
});

describe("oauthAvailability (T3.7)", () => {
  it("HTTPS 또는 localhost만 허용", () => {
    expect(oauthAvailability("https://desk.example.com").available).toBe(true);
    expect(oauthAvailability("https://desk.example.com").redirectUri).toBe(
      "https://desk.example.com/oauth/callback",
    );
    expect(oauthAvailability("http://localhost:8080").available).toBe(true);
    expect(oauthAvailability("http://192.168.0.10:8080").available).toBe(false);
    expect(oauthAvailability(null).available).toBe(false);
  });
});
