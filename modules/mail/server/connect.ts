import { AccountAuthError, type ModuleContext } from "@desk/module-sdk/server";
import { imapConfigSchema, type AccountInfo, type ServerEndpoint } from "@desk/shared";
import { ImapFlow } from "imapflow";

// 계정 → IMAP/SMTP 접속 정보 (T4.7, ADR 023). 인증은 ctx.accounts가 준다:
// IMAP 계정은 앱 비밀번호, Google은 OAuth 접근 토큰, Microsoft는 Outlook 리소스 토큰(XOAUTH2).
// 자격증명은 로그/에러에 넣지 않는다.

export type MailAuth =
  | { user: string; pass: string }
  | { user: string; accessToken: string; expiresAt: number };

export interface ServerLogin {
  endpoint: ServerEndpoint;
  auth: MailAuth;
}

export class MailAuthError extends Error {
  override name = "MailAuthError";
}

export function isMailAccount(a: AccountInfo): boolean {
  return (
    (a.kind === "google" || a.kind === "microsoft" || a.kind === "imap") &&
    a.services.includes("mail")
  );
}

/** OAuth 토큰은 보통 1시간이다. ImapFlow가 만료 전에 연결을 정리하게 넉넉히 50분으로 잡는다. */
const TOKEN_LIFETIME_MS = 50 * 60_000;

async function oauthAuth(
  ctx: ModuleContext,
  account: AccountInfo,
  resource?: "outlook",
): Promise<MailAuth> {
  const user = account.identity ?? "";
  if (user === "") throw new MailAuthError("계정 이메일 주소가 없습니다");
  const accessToken = await ctx.accounts.getAccessToken(
    account.id,
    resource === undefined ? undefined : { resource },
  );
  return { user, accessToken, expiresAt: Date.now() + TOKEN_LIFETIME_MS };
}

export async function imapLogin(ctx: ModuleContext, account: AccountInfo): Promise<ServerLogin> {
  const ep = ctx.accounts.endpoints().mail;
  if (account.kind === "google")
    return { endpoint: ep.google.imap, auth: await oauthAuth(ctx, account) };
  if (account.kind === "microsoft")
    return { endpoint: ep.microsoft.imap, auth: await oauthAuth(ctx, account, "outlook") };
  if (account.kind !== "imap") throw new MailAuthError("메일 계정이 아닙니다");
  const cfg = imapConfigSchema.safeParse(account.config);
  if (!cfg.success) throw new MailAuthError("IMAP 설정 형식 오류");
  const cred = await ctx.accounts.getCredentials(account.id);
  if (cred?.kind !== "imap") throw new MailAuthError("저장된 자격증명이 없습니다");
  return { endpoint: cfg.data.imap, auth: { user: cred.username, pass: cred.password } };
}

/** 계정 기본 SMTP (IMAP 계정의 SMTP, Google/Microsoft SMTP) */
export async function smtpLogin(
  ctx: ModuleContext,
  account: AccountInfo,
): Promise<ServerLogin | null> {
  const ep = ctx.accounts.endpoints().mail;
  if (account.kind === "google")
    return { endpoint: ep.google.smtp, auth: await oauthAuth(ctx, account) };
  if (account.kind === "microsoft")
    return { endpoint: ep.microsoft.smtp, auth: await oauthAuth(ctx, account, "outlook") };
  if (account.kind === "mailgun") {
    const cred = await ctx.accounts.getCredentials(account.id);
    const domain = typeof account.config["domain"] === "string" ? account.config["domain"] : "";
    const region = account.config["region"] === "eu" ? "eu" : "us";
    const user =
      typeof account.config["smtpUsername"] === "string" && account.config["smtpUsername"] !== ""
        ? account.config["smtpUsername"]
        : `postmaster@${domain}`;
    if (cred?.kind !== "mailgun") return null;
    return { endpoint: ep.mailgunSmtp[region], auth: { user, pass: cred.secret } };
  }
  if (account.kind !== "imap") return null;
  const cfg = imapConfigSchema.safeParse(account.config);
  if (!cfg.success || cfg.data.smtp === null) return null;
  const cred = await ctx.accounts.getCredentials(account.id);
  if (cred?.kind !== "imap") return null;
  return { endpoint: cfg.data.smtp, auth: { user: cred.username, pass: cred.smtpPassword } };
}

export interface ImapClientOptions {
  /** 자동 IDLE을 켤까 (IDLE 감시 연결만 true) */
  idle?: boolean;
}

/** 로그인까지 마친 ImapFlow 연결. 인증 거절은 MailAuthError로 바꿔 던진다. */
export async function openImap(
  login: ServerLogin,
  opts: ImapClientOptions = {},
): Promise<ImapFlow> {
  const { endpoint, auth } = login;
  const client = new ImapFlow({
    host: endpoint.host.replace(/^\[|\]$/g, ""),
    port: endpoint.port,
    secure: endpoint.security === "tls",
    doSTARTTLS:
      endpoint.security === "starttls" ? true : endpoint.security === "none" ? false : undefined,
    auth:
      "accessToken" in auth
        ? { user: auth.user, accessToken: auth.accessToken }
        : { user: auth.user, pass: auth.pass },
    logger: false,
    disableAutoIdle: opts.idle !== true,
    ...(opts.idle === true ? { autoIdleDelay: 1000 } : {}),
    clientInfo: { name: "Desk Station", version: "0.4" },
    connectionTimeout: 30_000,
    greetingTimeout: 16_000,
    socketTimeout: 10 * 60_000,
    ...("accessToken" in auth ? { sessionExpires: auth.expiresAt } : {}),
  });
  // 연결 오류 이벤트를 받지 않으면 프로세스가 죽는다. 실제 처리는 호출자가 close 이벤트/예외로 한다.
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (err) {
    client.close();
    if (isAuthFailure(err))
      throw new MailAuthError("메일 서버가 로그인을 거절했습니다", { cause: err });
    throw new Error(`메일 서버에 연결하지 못했습니다: ${errorText(err)}`, { cause: err });
  }
  return client;
}

export function isAuthFailure(err: unknown): boolean {
  if (err instanceof MailAuthError || err instanceof AccountAuthError) return true;
  if (typeof err !== "object" || err === null) return false;
  const e: Record<string, unknown> = { ...err };
  return (
    e["authenticationFailed"] === true ||
    e["serverResponseCode"] === "AUTHENTICATIONFAILED" ||
    e["code"] === "AuthenticationFailure" ||
    e["responseCode"] === 535
  );
}

/** 오류 메시지 (자격증명이 들어가지 않는 범위만, 길이 제한) */
export function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, " ").slice(0, 300);
}
