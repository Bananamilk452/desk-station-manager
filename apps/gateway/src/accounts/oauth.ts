import { createHash, randomBytes } from "node:crypto";
import { DEFAULT_MAIL_ENDPOINTS, type MailEndpoints } from "@desk/module-sdk/server";
import type { AccountServiceName, OAuthProvider } from "@desk/shared";
import { z } from "zod";

// OAuth 2.0 Authorization Code + PKCE (T3.3, ADR 018). 라이브러리 없이 fetch로 구현하고, 응답은 전부 zod로 검증한다.

export interface OAuthEndpoints {
  googleAuthUrl: string;
  googleTokenUrl: string;
  googleUserinfoUrl: string;
  /** `https://login.microsoftonline.com` (테넌트는 클라이언트 설정) */
  microsoftLoginBase: string;
  /** 토큰 엔드포인트 주소 (기본: microsoftLoginBase). E2E에서 브라우저와 gateway가 다른 주소로 목 서버에 접속할 때 쓴다 */
  microsoftTokenBase?: string;
  googleApi: string;
  googlePeopleApi: string;
  microsoftGraph: string;
  /** IMAP/SMTP/Mailgun 주소 (4단계, ADR 023) */
  mail: MailEndpoints;
}

export const DEFAULT_OAUTH_ENDPOINTS: OAuthEndpoints = {
  googleAuthUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  googleTokenUrl: "https://oauth2.googleapis.com/token",
  googleUserinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
  microsoftLoginBase: "https://login.microsoftonline.com",
  googleApi: "https://www.googleapis.com",
  googlePeopleApi: "https://people.googleapis.com",
  microsoftGraph: "https://graph.microsoft.com",
  mail: DEFAULT_MAIL_ENDPOINTS,
};

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  /** Microsoft 전용 */
  tenant: string;
}

export type OAuthService = Exclude<AccountServiceName, "send">;
export const OAUTH_SERVICES: OAuthService[] = ["mail", "calendar", "contacts"];

const GOOGLE_SCOPES: Record<OAuthService | "base", string[]> = {
  base: ["openid", "email", "profile"],
  mail: ["https://mail.google.com/"],
  calendar: ["https://www.googleapis.com/auth/calendar"],
  contacts: ["https://www.googleapis.com/auth/contacts.readonly"],
};

const MS_OUTLOOK = "https://outlook.office.com/";
const MS_SCOPES: Record<OAuthService | "base", string[]> = {
  base: ["openid", "email", "profile", "offline_access", "User.Read"],
  mail: [`${MS_OUTLOOK}IMAP.AccessAsUser.All`, `${MS_OUTLOOK}SMTP.Send`],
  calendar: ["Calendars.ReadWrite"],
  contacts: ["Contacts.Read"],
};

/** 동의 화면에 한 번에 요청할 scope (SPEC 7.3: 여러 scope를 한 번에) */
export function scopesFor(provider: OAuthProvider, services: OAuthService[]): string[] {
  const table = provider === "google" ? GOOGLE_SCOPES : MS_SCOPES;
  const out = [...table.base];
  for (const s of OAUTH_SERVICES) if (services.includes(s)) out.push(...(table[s] ?? []));
  return out;
}

/**
 * Microsoft는 접근 토큰 하나가 리소스 하나(Graph 또는 Outlook)에만 유효하다.
 * 같은 리프레시 토큰으로 리소스별 토큰을 따로 받는다.
 */
export function microsoftResourceScopes(
  resource: "graph" | "outlook",
  services: AccountServiceName[],
): string[] {
  if (resource === "outlook") return ["offline_access", ...MS_SCOPES.mail];
  const out = ["offline_access", "User.Read"];
  if (services.includes("calendar")) out.push(...MS_SCOPES.calendar);
  if (services.includes("contacts")) out.push(...MS_SCOPES.contacts);
  return out;
}

/** 실제로 허용된 scope → 계정이 제공하는 기능 */
export function servicesFromScopes(
  provider: OAuthProvider,
  granted: string[],
  requested: OAuthService[],
): AccountServiceName[] {
  const has = (list: string[]) =>
    list.every((s) => granted.some((g) => g.toLowerCase().endsWith(s.toLowerCase())));
  const out: AccountServiceName[] = [];
  if (provider === "google") {
    if (has(GOOGLE_SCOPES.mail)) out.push("mail", "send");
    if (has(GOOGLE_SCOPES.calendar)) out.push("calendar");
    if (has(GOOGLE_SCOPES.contacts)) out.push("contacts");
    return out;
  }
  // Microsoft 토큰 응답에는 Graph scope만 나온다. Outlook(메일)은 요청한 대로 두고 처음 쓸 때 확인한다.
  if (requested.includes("mail")) out.push("mail", "send");
  if (requested.includes("calendar") && has(MS_SCOPES.calendar)) out.push("calendar");
  if (requested.includes("contacts") && has(MS_SCOPES.contacts)) out.push("contacts");
  return out;
}

// ── PKCE / state ──────────────────────────────────────────

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export interface PendingAuth {
  provider: OAuthProvider;
  services: OAuthService[];
  /** 다시 연결하는 계정 */
  accountId: string | null;
  sessionId: string;
  verifier: string;
  redirectUri: string;
  createdAt: number;
}

export const STATE_TTL_MS = 10 * 60_000;
const MAX_PENDING = 20;

/**
 * 진행 중인 OAuth 요청. state는 1회용이고, 시작한 세션에서만 완료할 수 있으며, 10분 뒤 만료된다.
 * 단일 gateway 프로세스 전제라 메모리에 둔다 (재시작하면 다시 시작하면 된다).
 */
export class PendingAuthStore {
  readonly #items = new Map<string, PendingAuth>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  create(p: Omit<PendingAuth, "createdAt">): string {
    this.#sweep();
    while (this.#items.size >= MAX_PENDING) {
      const oldest = this.#items.keys().next().value;
      if (oldest === undefined) break;
      this.#items.delete(oldest);
    }
    const state = randomBytes(32).toString("base64url");
    this.#items.set(state, { ...p, createdAt: this.#now() });
    return state;
  }

  /** 꺼내면서 지운다. 세션이 다르거나 만료됐으면 null */
  take(state: string, sessionId: string): PendingAuth | null {
    const p = this.#items.get(state);
    if (p === undefined) return null;
    this.#items.delete(state);
    if (p.sessionId !== sessionId) return null;
    if (this.#now() - p.createdAt > STATE_TTL_MS) return null;
    return p;
  }

  #sweep() {
    const now = this.#now();
    for (const [k, v] of this.#items) if (now - v.createdAt > STATE_TTL_MS) this.#items.delete(k);
  }
}

// ── 엔드포인트 ────────────────────────────────────────────

function msBase(ep: OAuthEndpoints, client: OAuthClient, base = ep.microsoftLoginBase) {
  const tenant = /^[A-Za-z0-9.-]{1,64}$/.test(client.tenant) ? client.tenant : "common";
  return `${base.replace(/\/$/, "")}/${tenant}/oauth2/v2.0`;
}

export function authorizeUrl(opts: {
  provider: OAuthProvider;
  endpoints: OAuthEndpoints;
  client: OAuthClient;
  redirectUri: string;
  scopes: string[];
  state: string;
  challenge: string;
  loginHint?: string | null;
}): string {
  const base =
    opts.provider === "google"
      ? opts.endpoints.googleAuthUrl
      : `${msBase(opts.endpoints, opts.client)}/authorize`;
  const url = new URL(base);
  const q = url.searchParams;
  q.set("client_id", opts.client.clientId);
  q.set("redirect_uri", opts.redirectUri);
  q.set("response_type", "code");
  q.set("scope", opts.scopes.join(" "));
  q.set("state", opts.state);
  q.set("code_challenge", opts.challenge);
  q.set("code_challenge_method", "S256");
  if (opts.provider === "google") {
    // 리프레시 토큰을 매번 받으려면 offline + consent가 필요하다
    q.set("access_type", "offline");
    q.set("prompt", "consent");
    q.set("include_granted_scopes", "true");
  } else {
    q.set("prompt", "select_account");
    q.set("response_mode", "query");
  }
  if (opts.loginHint !== undefined && opts.loginHint !== null && opts.loginHint !== "")
    q.set("login_hint", opts.loginHint);
  return url.toString();
}

export function tokenUrl(provider: OAuthProvider, ep: OAuthEndpoints, client: OAuthClient) {
  return provider === "google"
    ? ep.googleTokenUrl
    : `${msBase(ep, client, ep.microsoftTokenBase ?? ep.microsoftLoginBase)}/token`;
}

export const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(8192),
  token_type: z.string().optional(),
  expires_in: z.coerce
    .number()
    .int()
    .positive()
    .max(86_400 * 30)
    .optional(),
  refresh_token: z.string().min(1).max(8192).optional(),
  scope: z.string().max(4096).optional(),
});
export type TokenResponse = z.infer<typeof tokenResponseSchema>;

const tokenErrorSchema = z.object({
  error: z.string().max(200),
  error_description: z.string().max(2000).optional(),
});

/** 토큰 엔드포인트 실패. `invalid_grant`면 재동의가 필요하다. 메시지에 토큰 값은 넣지 않는다. */
export class OAuthTokenError extends Error {
  override name = "OAuthTokenError";
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
  get needsReauth(): boolean {
    return this.code === "invalid_grant" || this.code === "invalid_client" || this.status === 401;
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export async function postToken(
  fetchFn: FetchFn,
  url: string,
  params: Record<string, string>,
): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new OAuthTokenError("network", 0, "토큰 서버에 연결하지 못했습니다");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = tokenErrorSchema.safeParse(body);
    const code = err.success ? err.data.error : `http_${res.status}`;
    const desc = err.success ? (err.data.error_description ?? "").slice(0, 200) : "";
    throw new OAuthTokenError(
      code,
      res.status,
      `토큰 요청 실패: ${code}${desc ? ` (${desc})` : ""}`,
    );
  }
  const parsed = tokenResponseSchema.safeParse(body);
  if (!parsed.success)
    throw new OAuthTokenError("invalid_response", res.status, "토큰 응답 형식 오류");
  return parsed.data;
}

export function exchangeCode(opts: {
  fetchFn: FetchFn;
  provider: OAuthProvider;
  endpoints: OAuthEndpoints;
  client: OAuthClient;
  code: string;
  verifier: string;
  redirectUri: string;
  scopes?: string[];
}): Promise<TokenResponse> {
  return postToken(opts.fetchFn, tokenUrl(opts.provider, opts.endpoints, opts.client), {
    grant_type: "authorization_code",
    code: opts.code,
    redirect_uri: opts.redirectUri,
    client_id: opts.client.clientId,
    client_secret: opts.client.clientSecret,
    code_verifier: opts.verifier,
    ...(opts.scopes === undefined ? {} : { scope: opts.scopes.join(" ") }),
  });
}

export function refreshToken(opts: {
  fetchFn: FetchFn;
  provider: OAuthProvider;
  endpoints: OAuthEndpoints;
  client: OAuthClient;
  refreshToken: string;
  scopes?: string[];
}): Promise<TokenResponse> {
  return postToken(opts.fetchFn, tokenUrl(opts.provider, opts.endpoints, opts.client), {
    grant_type: "refresh_token",
    refresh_token: opts.refreshToken,
    client_id: opts.client.clientId,
    client_secret: opts.client.clientSecret,
    ...(opts.scopes === undefined ? {} : { scope: opts.scopes.join(" ") }),
  });
}

const googleUserSchema = z.object({
  email: z.string().max(320),
  name: z.string().max(200).optional(),
});
const msUserSchema = z.object({
  mail: z.string().max(320).nullable().optional(),
  userPrincipalName: z.string().max(320).optional(),
  displayName: z.string().max(200).nullable().optional(),
});

/** 접근 토큰으로 계정 이메일을 가져온다 */
export async function fetchIdentity(
  fetchFn: FetchFn,
  provider: OAuthProvider,
  endpoints: OAuthEndpoints,
  accessToken: string,
): Promise<{ email: string; name: string | null }> {
  const url =
    provider === "google"
      ? endpoints.googleUserinfoUrl
      : `${endpoints.microsoftGraph.replace(/\/$/, "")}/v1.0/me`;
  const res = await fetchFn(url, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok)
    throw new OAuthTokenError(`http_${res.status}`, res.status, "계정 정보를 가져오지 못했습니다");
  const body: unknown = await res.json();
  if (provider === "google") {
    const u = googleUserSchema.parse(body);
    return { email: u.email, name: u.name ?? null };
  }
  const u = msUserSchema.parse(body);
  return { email: u.mail ?? u.userPrincipalName ?? "", name: u.displayName ?? null };
}
