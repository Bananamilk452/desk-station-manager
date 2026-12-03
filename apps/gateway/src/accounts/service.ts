import { desc, eq, schema, sql, type Database } from "@desk/db";
import { AccountAuthError, type ModuleAccounts } from "@desk/module-sdk/server";
import {
  AppError,
  credentialAccountInputSchema,
  davConfigSchema,
  ErrorCode,
  imapConfigSchema,
  mailgunConfigSchema,
  type AccountCredentials,
  type AccountInfo,
  type AccountKind,
  type AccountServiceName,
  type ConnectionTestResult,
  type CredentialAccountInput,
  type OAuthClientStatus,
  type OAuthProvider,
} from "@desk/shared";
import { z } from "zod";
import type { SecretStore } from "../core/secrets.ts";
import type { Logger } from "../logger.ts";
import type { NotificationBus } from "../notifications/bus.ts";
import type { NotificationService } from "../notifications/service.ts";
import {
  authorizeUrl,
  createPkce,
  exchangeCode,
  fetchIdentity,
  microsoftResourceScopes,
  OAuthTokenError,
  PendingAuthStore,
  refreshToken,
  scopesFor,
  servicesFromScopes,
  type FetchFn,
  type OAuthClient,
  type OAuthEndpoints,
  type OAuthService,
} from "./oauth.ts";
import { probeDav, probeImap, probeMailgunApi, probeSmtp, type ProbeResult } from "./probes.ts";

// 연결된 계정 서비스 (SPEC 7.3, T3.1~T3.9, ADR 017/018).
// 토큰 저장(암호화)/갱신/재동의 감지를 여기 한 곳에서 한다. 모듈은 ctx.accounts(moduleApi)만 쓴다.

export const REAUTH_CATEGORY = "accounts.reauth";
const TOKEN_KEY = (id: string) => `accounts.token:${id}`;
const CRED_KEY = (id: string) => `accounts.cred:${id}`;
const CLIENT_KEY = (p: OAuthProvider) => `accounts.oauth_client:${p}`;
/** 만료 이 시간 전부터 새 토큰을 받는다 */
const REFRESH_MARGIN_MS = 60_000;

const tokenRecordSchema = z.object({
  refreshToken: z.string().nullable(),
  tokens: z.record(z.string(), z.object({ accessToken: z.string(), expiresAt: z.number() })),
});
type TokenRecord = z.infer<typeof tokenRecordSchema>;

const clientRecordSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  tenant: z.string().default("common"),
});

const credRecordSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("imap"), password: z.string(), smtpPassword: z.string().nullable() }),
  z.object({ kind: z.literal("dav"), password: z.string() }),
  z.object({ kind: z.literal("mailgun"), secret: z.string() }),
]);
type CredRecord = z.infer<typeof credRecordSchema>;

type Row = typeof schema.connectedAccounts.$inferSelect;

function isKind(v: string): v is AccountKind {
  return ["google", "microsoft", "imap", "dav", "mailgun"].includes(v);
}
function isService(v: string): v is AccountServiceName {
  return ["mail", "send", "calendar", "contacts"].includes(v);
}
function isOAuthKind(k: AccountKind): k is OAuthProvider {
  return k === "google" || k === "microsoft";
}

export function toInfo(r: Row): AccountInfo {
  return {
    id: r.id,
    kind: isKind(r.kind) ? r.kind : "imap",
    label: r.label,
    identity: r.identity,
    services: r.services.filter(isService),
    status: r.status === "reauth" || r.status === "error" ? r.status : "ok",
    lastError: r.lastError,
    config: r.config,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function credentialServices(input: CredentialAccountInput): AccountServiceName[] {
  if (input.kind === "imap") return input.config.smtp === null ? ["mail"] : ["mail", "send"];
  if (input.kind === "mailgun") return ["send"];
  const out: AccountServiceName[] = [];
  if (input.config.calendar) out.push("calendar");
  if (input.config.contacts) out.push("contacts");
  return out;
}

function credRecordOf(input: CredentialAccountInput): CredRecord {
  if (input.kind === "imap")
    return { kind: "imap", password: input.password, smtpPassword: input.smtpPassword ?? null };
  if (input.kind === "dav") return { kind: "dav", password: input.password };
  return { kind: "mailgun", secret: input.secret };
}

function credentialIdentity(input: CredentialAccountInput): string {
  if (input.kind === "mailgun") return input.config.domain;
  return input.config.username;
}

/** 공개 주소로 OAuth를 쓸 수 있는지 (T3.7): HTTPS 또는 localhost만 */
export function oauthAvailability(publicOrigin: string | null): {
  available: boolean;
  reason: string | null;
  redirectUri: string | null;
} {
  if (publicOrigin === null)
    return {
      available: false,
      reason: "공개 주소(PUBLIC_ORIGIN)가 없습니다. 설정 → 일반에서 HTTPS 주소를 먼저 정하세요.",
      redirectUri: null,
    };
  const u = new URL(publicOrigin);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  const redirectUri = `${u.origin}/oauth/callback`;
  if (u.protocol === "https:" || (u.protocol === "http:" && local))
    return { available: true, reason: null, redirectUri };
  return {
    available: false,
    reason:
      "Google/Microsoft는 HTTPS 주소(또는 localhost)로만 리디렉션합니다. HTTPS를 구성한 뒤 공개 주소를 https://로 바꾸세요.",
    redirectUri,
  };
}

export interface AccountServiceDeps {
  db: Database;
  secrets: SecretStore;
  logger: Logger;
  notifications: NotificationService;
  bus: NotificationBus;
  endpoints: OAuthEndpoints;
  publicOrigin: () => Promise<string | null>;
  fetchFn?: FetchFn;
  now?: () => number;
}

export type AccountService = ReturnType<typeof createAccountService>;

export function createAccountService(deps: AccountServiceDeps) {
  const { db, secrets, logger } = deps;
  const fetchFn: FetchFn = deps.fetchFn ?? ((i, init) => fetch(i, init));
  const now = deps.now ?? Date.now;
  const pending = new PendingAuthStore(now);
  const inflight = new Map<string, Promise<string>>();

  const changed = (id: string) =>
    deps.bus.broadcast({
      event: "module",
      data: { moduleId: "accounts", type: "changed", data: { id } },
    });

  const row = async (id: string): Promise<Row | undefined> => {
    if (!z.uuid().safeParse(id).success) return undefined;
    return db.query.connectedAccounts.findFirst({ where: eq(schema.connectedAccounts.id, id) });
  };
  const mustRow = async (id: string): Promise<Row> => {
    const r = await row(id);
    if (r === undefined) throw new AppError(ErrorCode.NotFound, "계정을 찾을 수 없습니다");
    return r;
  };

  const readJson = async <T>(key: string, s: z.ZodType<T>): Promise<T | null> => {
    const raw = await secrets.get(key);
    if (raw === null) return null;
    try {
      const parsed = s.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  const getClient = async (p: OAuthProvider): Promise<OAuthClient | null> =>
    readJson(CLIENT_KEY(p), clientRecordSchema);

  const setStatus = async (
    id: string,
    status: "ok" | "reauth" | "error",
    lastError: string | null,
  ) => {
    await db
      .update(schema.connectedAccounts)
      .set({ status, lastError, updatedAt: sql`now()` })
      .where(eq(schema.connectedAccounts.id, id));
    changed(id);
  };

  /** 재동의 필요 (T3.5): 상태를 바꾸고 `accounts.reauth` 알림을 보낸다 */
  const markReauth = async (r: Row, message: string) => {
    const already = r.status === "reauth";
    await setStatus(r.id, "reauth", message.slice(0, 300));
    if (already) return;
    logger.warn({ accountId: r.id, kind: r.kind }, "account needs re-authorization");
    await deps.notifications
      .notify({
        category: REAUTH_CATEGORY,
        title: `${r.label} 계정을 다시 연결해야 합니다`,
        body: `${r.identity ?? r.kind}: ${message.slice(0, 200)}`,
        link: `/app/accounts?id=${r.id}`,
        severity: "warning",
        tag: `${REAUTH_CATEGORY}:${r.id}`,
      })
      .catch((err: unknown) => logger.error({ err }, "reauth notification failed"));
  };

  const refreshAccess = async (r: Row, resource: string): Promise<string> => {
    if (!isKind(r.kind) || !isOAuthKind(r.kind)) throw new Error("OAuth 계정이 아닙니다");
    const provider = r.kind;
    const client = await getClient(provider);
    if (client === null) {
      await markReauth(r, "OAuth 클라이언트 설정이 없습니다");
      throw new AccountAuthError(r.id, "OAuth 클라이언트 설정이 없습니다");
    }
    const rec = await readJson(TOKEN_KEY(r.id), tokenRecordSchema);
    if (rec?.refreshToken == null) {
      await markReauth(r, "리프레시 토큰이 없습니다");
      throw new AccountAuthError(r.id, "리프레시 토큰이 없습니다");
    }
    try {
      const res = await refreshToken({
        fetchFn,
        provider,
        endpoints: deps.endpoints,
        client,
        refreshToken: rec.refreshToken,
        ...(provider === "microsoft"
          ? {
              scopes: microsoftResourceScopes(
                resource === "outlook" ? "outlook" : "graph",
                r.services.filter(isService),
              ),
            }
          : {}),
      });
      const next: TokenRecord = {
        refreshToken: res.refresh_token ?? rec.refreshToken,
        tokens: {
          ...rec.tokens,
          [resource]: {
            accessToken: res.access_token,
            expiresAt: now() + (res.expires_in ?? 3600) * 1000,
          },
        },
      };
      await secrets.set(TOKEN_KEY(r.id), JSON.stringify(next));
      if (r.status !== "ok") await setStatus(r.id, "ok", null);
      return res.access_token;
    } catch (err) {
      if (err instanceof OAuthTokenError && err.needsReauth) {
        await markReauth(r, err.message);
        throw new AccountAuthError(r.id, err.message);
      }
      const msg = err instanceof Error ? err.message : "토큰 갱신 실패";
      await setStatus(r.id, "error", msg.slice(0, 300));
      throw new AppError(ErrorCode.Unavailable, msg);
    }
  };

  /** T3.4: 유효한 접근 토큰. 같은 계정/리소스의 동시 갱신은 하나로 합친다. */
  const getAccessToken = (
    id: string,
    opts: { resource?: "graph" | "outlook"; force?: boolean } = {},
  ): Promise<string> => {
    const key = `${id}:${opts.resource ?? "default"}`;
    const running = inflight.get(key);
    if (running !== undefined) return running;
    const p = loadAccessToken(id, opts).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };

  const loadAccessToken = async (
    id: string,
    opts: { resource?: "graph" | "outlook"; force?: boolean },
  ): Promise<string> => {
    const r = await row(id);
    if (r === undefined) throw new AccountAuthError(id, "계정을 찾을 수 없습니다");
    if (!isKind(r.kind) || !isOAuthKind(r.kind)) throw new Error("OAuth 계정이 아닙니다");
    if (r.status === "reauth")
      throw new AccountAuthError(id, r.lastError ?? "다시 연결해야 합니다");
    const resource = r.kind === "microsoft" ? (opts.resource ?? "graph") : "default";
    if (opts.force !== true) {
      const rec = await readJson(TOKEN_KEY(id), tokenRecordSchema);
      const t = rec?.tokens[resource];
      if (t !== undefined && t.expiresAt - REFRESH_MARGIN_MS > now()) return t.accessToken;
    }
    return refreshAccess(r, resource);
  };

  const getCredentials = async (id: string): Promise<AccountCredentials | null> => {
    const r = await row(id);
    if (r === undefined) return null;
    const cred = await readJson(CRED_KEY(id), credRecordSchema);
    if (cred === null) return null;
    if (cred.kind === "imap") {
      const cfg = imapConfigSchema.safeParse(r.config);
      if (!cfg.success) return null;
      return {
        kind: "imap",
        username: cfg.data.username,
        password: cred.password,
        smtpPassword: cred.smtpPassword ?? cred.password,
      };
    }
    if (cred.kind === "dav") {
      const cfg = davConfigSchema.safeParse(r.config);
      if (!cfg.success) return null;
      return { kind: "dav", username: cfg.data.username, password: cred.password };
    }
    return { kind: "mailgun", secret: cred.secret };
  };

  const list = async (filter: { kind?: AccountKind; service?: AccountServiceName } = {}) => {
    const rows = await db.query.connectedAccounts.findMany({
      orderBy: [desc(schema.connectedAccounts.createdAt)],
    });
    return rows
      .map(toInfo)
      .filter((a) => filter.kind === undefined || a.kind === filter.kind)
      .filter((a) => filter.service === undefined || a.services.includes(filter.service));
  };

  const testCredentials = async (input: CredentialAccountInput): Promise<ConnectionTestResult> => {
    const checks: ConnectionTestResult["checks"] = [];
    const push = (name: string, r: ProbeResult) =>
      checks.push({ name, ok: r.ok, message: r.message });
    if (input.kind === "imap") {
      const user = input.config.username;
      push(
        "IMAP",
        await probeImap(input.config.imap, { username: user, password: input.password }),
      );
      if (input.config.smtp !== null)
        push(
          "SMTP",
          await probeSmtp(input.config.smtp, {
            username: user,
            password: input.smtpPassword ?? input.password,
          }),
        );
    } else if (input.kind === "dav") {
      push("DAV", await probeDav(fetchFn, input.config.url, input.config.username, input.password));
    } else if (input.config.method === "api") {
      push(
        "Mailgun API",
        await probeMailgunApi(
          fetchFn,
          deps.endpoints.mail.mailgunApi[input.config.region],
          input.config.domain,
          input.secret,
        ),
      );
    } else {
      push(
        "Mailgun SMTP",
        await probeSmtp(deps.endpoints.mail.mailgunSmtp[input.config.region], {
          username: input.config.smtpUsername ?? `postmaster@${input.config.domain}`,
          password: input.secret,
        }),
      );
    }
    return { ok: checks.every((c) => c.ok), checks };
  };

  /** 저장된 계정을 입력 형식으로 되돌린다 (시크릿 포함, 서버 안에서만 쓴다) */
  const storedInput = async (r: Row): Promise<CredentialAccountInput | null> => {
    const cred = await readJson(CRED_KEY(r.id), credRecordSchema);
    if (cred === null) return null;
    if (cred.kind === "imap") {
      const config = imapConfigSchema.safeParse(r.config);
      if (!config.success) return null;
      return {
        kind: "imap",
        label: r.label,
        config: config.data,
        password: cred.password,
        ...(cred.smtpPassword === null ? {} : { smtpPassword: cred.smtpPassword }),
      };
    }
    if (cred.kind === "dav") {
      const config = davConfigSchema.safeParse(r.config);
      return config.success
        ? { kind: "dav", label: r.label, config: config.data, password: cred.password }
        : null;
    }
    const config = mailgunConfigSchema.safeParse(r.config);
    return config.success
      ? { kind: "mailgun", label: r.label, config: config.data, secret: cred.secret }
      : null;
  };

  const service = {
    list,
    get: async (id: string) => {
      const r = await row(id);
      return r === undefined ? null : toInfo(r);
    },
    getAccessToken,
    getCredentials,

    // ── OAuth 클라이언트 (T3.2) ──
    clients: async (): Promise<OAuthClientStatus[]> => {
      const { redirectUri } = oauthAvailability(await deps.publicOrigin());
      const out: OAuthClientStatus[] = [];
      for (const provider of ["google", "microsoft"] as const) {
        const c = await getClient(provider);
        out.push({
          provider,
          configured: c !== null,
          clientId: c?.clientId ?? null,
          tenant: provider === "microsoft" ? (c?.tenant ?? "common") : null,
          redirectUri,
        });
      }
      return out;
    },
    setClient: async (
      provider: OAuthProvider,
      input: { clientId: string; clientSecret?: string | undefined; tenant?: string | undefined },
    ) => {
      const prev = await getClient(provider);
      const clientSecret = input.clientSecret ?? prev?.clientSecret;
      if (clientSecret === undefined)
        throw new AppError(
          ErrorCode.ValidationFailed,
          "클라이언트 보안 비밀번호(Secret)를 입력하세요",
        );
      await secrets.set(
        CLIENT_KEY(provider),
        JSON.stringify({
          clientId: input.clientId,
          clientSecret,
          tenant: input.tenant ?? prev?.tenant ?? "common",
        }),
      );
    },
    deleteClient: async (provider: OAuthProvider) => {
      await secrets.delete(CLIENT_KEY(provider));
    },

    availability: async () => oauthAvailability(await deps.publicOrigin()),

    // ── OAuth 흐름 (T3.3) ──
    startOAuth: async (input: {
      provider: OAuthProvider;
      services: OAuthService[];
      accountId: string | null;
      sessionId: string;
    }): Promise<{ url: string }> => {
      const avail = oauthAvailability(await deps.publicOrigin());
      if (!avail.available || avail.redirectUri === null)
        throw new AppError(ErrorCode.BadRequest, avail.reason ?? "OAuth를 쓸 수 없습니다");
      const client = await getClient(input.provider);
      if (client === null)
        throw new AppError(ErrorCode.BadRequest, "OAuth 클라이언트 ID/Secret을 먼저 등록하세요");
      let loginHint: string | null = null;
      if (input.accountId !== null) {
        const r = await mustRow(input.accountId);
        if (r.kind !== input.provider)
          throw new AppError(ErrorCode.BadRequest, "계정 종류가 다릅니다");
        loginHint = r.identity;
      }
      if (input.services.length === 0)
        throw new AppError(ErrorCode.ValidationFailed, "연결할 기능을 하나 이상 고르세요");
      const pkce = createPkce();
      const state = pending.create({
        provider: input.provider,
        services: input.services,
        accountId: input.accountId,
        sessionId: input.sessionId,
        verifier: pkce.verifier,
        redirectUri: avail.redirectUri,
      });
      return {
        url: authorizeUrl({
          provider: input.provider,
          endpoints: deps.endpoints,
          client,
          redirectUri: avail.redirectUri,
          scopes: scopesFor(input.provider, input.services),
          state,
          challenge: pkce.challenge,
          loginHint,
        }),
      };
    },

    completeOAuth: async (input: { state: string; code: string; sessionId: string }) => {
      const p = pending.take(input.state, input.sessionId);
      if (p === null)
        throw new AppError(
          ErrorCode.BadRequest,
          "인증 요청이 만료되었거나 올바르지 않습니다. 다시 시도하세요.",
        );
      const client = await getClient(p.provider);
      if (client === null)
        throw new AppError(ErrorCode.BadRequest, "OAuth 클라이언트 설정이 없습니다");
      let tokens;
      try {
        tokens = await exchangeCode({
          fetchFn,
          provider: p.provider,
          endpoints: deps.endpoints,
          client,
          code: input.code,
          verifier: p.verifier,
          redirectUri: p.redirectUri,
          ...(p.provider === "microsoft"
            ? { scopes: microsoftResourceScopes("graph", p.services) }
            : {}),
        });
      } catch (err) {
        throw new AppError(
          ErrorCode.BadRequest,
          err instanceof OAuthTokenError ? err.message : "토큰을 받지 못했습니다",
        );
      }
      if (tokens.refresh_token === undefined)
        throw new AppError(
          ErrorCode.BadRequest,
          "리프레시 토큰을 받지 못했습니다. 계정 보안 설정에서 이 앱의 접근 권한을 지운 뒤 다시 연결하세요.",
        );
      const identity = await fetchIdentity(
        fetchFn,
        p.provider,
        deps.endpoints,
        tokens.access_token,
      ).catch(() => {
        throw new AppError(ErrorCode.BadRequest, "계정 정보를 가져오지 못했습니다");
      });
      const granted =
        tokens.scope?.split(/\s+/).filter(Boolean) ?? scopesFor(p.provider, p.services);
      const services = servicesFromScopes(p.provider, granted, p.services);
      const resource = p.provider === "microsoft" ? "graph" : "default";
      const record: TokenRecord = {
        refreshToken: tokens.refresh_token,
        tokens: {
          [resource]: {
            accessToken: tokens.access_token,
            expiresAt: now() + (tokens.expires_in ?? 3600) * 1000,
          },
        },
      };

      let target: Row | undefined;
      if (p.accountId !== null) {
        target = await mustRow(p.accountId);
        if (
          target.identity !== null &&
          target.identity.toLowerCase() !== identity.email.toLowerCase()
        )
          throw new AppError(
            ErrorCode.Conflict,
            `다른 계정(${identity.email})으로 로그인했습니다. ${target.identity}로 다시 시도하세요.`,
          );
      } else {
        const all = await db.query.connectedAccounts.findMany({
          where: eq(schema.connectedAccounts.kind, p.provider),
        });
        target = all.find((a) => a.identity?.toLowerCase() === identity.email.toLowerCase());
      }
      let id: string;
      if (target !== undefined) {
        id = target.id;
        await db
          .update(schema.connectedAccounts)
          .set({
            services,
            scopes: granted,
            status: "ok",
            lastError: null,
            config: { email: identity.email },
            updatedAt: sql`now()`,
          })
          .where(eq(schema.connectedAccounts.id, id));
      } else {
        const [created] = await db
          .insert(schema.connectedAccounts)
          .values({
            kind: p.provider,
            label: p.provider === "google" ? "Google" : "Microsoft",
            identity: identity.email,
            services,
            scopes: granted,
            config: { email: identity.email },
          })
          .returning();
        if (created === undefined) throw new Error("계정을 만들지 못했습니다");
        id = created.id;
      }
      await secrets.set(TOKEN_KEY(id), JSON.stringify(record));
      changed(id);
      const info = await service.get(id);
      if (info === null) throw new Error("계정을 찾을 수 없습니다");
      return { account: info, reconnected: target !== undefined };
    },

    // ── 자격증명 계정 (T3.6) ──
    testInput: testCredentials,
    createCredential: async (input: CredentialAccountInput): Promise<AccountInfo> => {
      const [created] = await db
        .insert(schema.connectedAccounts)
        .values({
          kind: input.kind,
          label: input.label,
          identity: credentialIdentity(input),
          services: credentialServices(input),
          config: input.config,
        })
        .returning();
      if (created === undefined) throw new Error("계정을 만들지 못했습니다");
      await secrets.set(CRED_KEY(created.id), JSON.stringify(credRecordOf(input)));
      changed(created.id);
      return toInfo(created);
    },
    /** 시크릿을 비워 보내면 기존 값을 유지한다 */
    updateCredential: async (
      id: string,
      patch: {
        label?: string;
        config?: unknown;
        password?: string;
        smtpPassword?: string;
        secret?: string;
      },
    ): Promise<AccountInfo> => {
      const r = await mustRow(id);
      if (!isKind(r.kind)) throw new AppError(ErrorCode.BadRequest, "알 수 없는 계정 종류");
      if (isOAuthKind(r.kind)) {
        if (patch.label === undefined)
          throw new AppError(ErrorCode.BadRequest, "OAuth 계정은 이름만 바꿀 수 있습니다");
        await db
          .update(schema.connectedAccounts)
          .set({ label: patch.label, updatedAt: sql`now()` })
          .where(eq(schema.connectedAccounts.id, id));
        changed(id);
        return toInfo(await mustRow(id));
      }
      const prev = await storedInput(r);
      if (prev === null)
        throw new AppError(
          ErrorCode.Conflict,
          "저장된 자격증명을 읽지 못했습니다. 계정을 다시 만드세요.",
        );
      const merged: unknown = {
        ...prev,
        ...(patch.label === undefined ? {} : { label: patch.label }),
        ...(patch.config === undefined ? {} : { config: patch.config }),
        ...(patch.password === undefined ? {} : { password: patch.password }),
        ...(patch.smtpPassword === undefined ? {} : { smtpPassword: patch.smtpPassword }),
        ...(patch.secret === undefined ? {} : { secret: patch.secret }),
      };
      const parsed = credentialAccountInputSchema.safeParse(merged);
      if (!parsed.success)
        throw new AppError(
          ErrorCode.ValidationFailed,
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        );
      const input = parsed.data;
      await db
        .update(schema.connectedAccounts)
        .set({
          label: input.label,
          identity: credentialIdentity(input),
          services: credentialServices(input),
          config: input.config,
          status: "ok",
          lastError: null,
          updatedAt: sql`now()`,
        })
        .where(eq(schema.connectedAccounts.id, id));
      await secrets.set(CRED_KEY(id), JSON.stringify(credRecordOf(input)));
      changed(id);
      return toInfo(await mustRow(id));
    },

    remove: async (id: string) => {
      const r = await mustRow(id);
      await db.delete(schema.connectedAccounts).where(eq(schema.connectedAccounts.id, id));
      await secrets.delete(TOKEN_KEY(id));
      await secrets.delete(CRED_KEY(id));
      changed(id);
      return toInfo(r);
    },

    /** 저장된 계정의 연결 테스트 */
    test: async (id: string): Promise<ConnectionTestResult> => {
      const r = await mustRow(id);
      if (isKind(r.kind) && isOAuthKind(r.kind)) {
        try {
          const token = await getAccessToken(id, { force: true });
          const who = await fetchIdentity(fetchFn, r.kind, deps.endpoints, token);
          return { ok: true, checks: [{ name: "토큰 갱신", ok: true, message: who.email }] };
        } catch (err) {
          return {
            ok: false,
            checks: [
              {
                name: "토큰 갱신",
                ok: false,
                message: err instanceof Error ? err.message : "실패",
              },
            ],
          };
        }
      }
      const input = await storedInput(r);
      if (input === null)
        return {
          ok: false,
          checks: [{ name: "자격증명", ok: false, message: "저장된 자격증명이 없습니다" }],
        };
      const res = await testCredentials(input);
      await setStatus(
        id,
        res.ok ? "ok" : "error",
        res.ok ? null : (res.checks.find((c) => !c.ok)?.message ?? null),
      );
      return res;
    },

    reportAuthFailure: async (id: string, message: string) => {
      const r = await row(id);
      if (r !== undefined) await markReauth(r, message);
    },

    /** 주기 점검 (T3.5): 리프레시 토큰이 아직 유효한지 미리 확인한다 (Google "테스트" 앱의 7일 만료 등) */
    checkAll: async () => {
      const rows = await db.query.connectedAccounts.findMany();
      for (const r of rows) {
        if (!isKind(r.kind) || !isOAuthKind(r.kind) || r.status === "reauth") continue;
        await getAccessToken(r.id, { force: true }).catch((err: unknown) =>
          logger.warn(
            { accountId: r.id, err: err instanceof Error ? err.message : String(err) },
            "account check failed",
          ),
        );
      }
    },

    moduleApi: (): ModuleAccounts => ({
      list,
      get: (id) => service.get(id),
      getAccessToken: (id, opts) => getAccessToken(id, opts ?? {}),
      getCredentials,
      reportAuthFailure: (id, message) => service.reportAuthFailure(id, message),
      endpoints: () => ({
        googleApi: deps.endpoints.googleApi,
        googlePeopleApi: deps.endpoints.googlePeopleApi,
        microsoftGraph: deps.endpoints.microsoftGraph,
        mail: deps.endpoints.mail,
      }),
    }),
  };
  return service;
}
