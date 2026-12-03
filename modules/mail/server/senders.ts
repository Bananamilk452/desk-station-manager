import { AccountAuthError, type ModuleContext } from "@desk/module-sdk/server";
import { mailgunConfigSchema, type AccountInfo } from "@desk/shared";
import { createTransport } from "nodemailer";
import { z } from "zod";
import type { SendKind } from "../shared/types.ts";
import { errorText, isAuthFailure, smtpLogin, type ServerLogin } from "./connect.ts";

// MailSender (T4.8, ADR 025): 발송은 항상 이 인터페이스 뒤에서 한다.
// 방식 A gmail-alias: Gmail API messages.send (From 별칭이면 Gmail이 별칭의 SMTP(smtpMsa)로 릴레이, SENT에 저장)
// 방식 B smtp: 계정 SMTP (IMAP 계정, Microsoft, Mailgun SMTP)
// 방식 C mailgun-api: Mailgun messages.mime

export interface SendEnvelope {
  from: string;
  to: string[];
}

export interface SendOutcome {
  /** 서버가 보낸편지함에 사본을 남겼는가 (방식 A) */
  savedToSent: boolean;
  providerId: string | null;
}

export interface MailSender {
  kind: SendKind;
  /** withBcc: Bcc 헤더를 남긴 원문, withoutBcc: 뺀 원문 */
  send(raw: { withBcc: Buffer; withoutBcc: Buffer }, envelope: SendEnvelope): Promise<SendOutcome>;
}

export class SendError extends Error {
  override name = "SendError";
  /** 계정을 다시 연결해야 하는가 */
  readonly reauth: boolean;
  constructor(message: string, reauth = false) {
    super(message);
    this.reauth = reauth;
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const gmailSendResponse = z.object({
  id: z.string().max(200),
  threadId: z.string().max(200).optional(),
});

export class GmailApiSender implements MailSender {
  readonly kind = "gmail-alias" as const;
  readonly #ctx: ModuleContext;
  readonly #account: AccountInfo;
  readonly #fetch: FetchFn;
  readonly #threadId: string | null;

  constructor(
    ctx: ModuleContext,
    account: AccountInfo,
    fetchFn: FetchFn,
    threadId: string | null = null,
  ) {
    this.#ctx = ctx;
    this.#account = account;
    this.#fetch = fetchFn;
    this.#threadId = threadId;
  }

  async send(raw: { withBcc: Buffer }): Promise<SendOutcome> {
    let token: string;
    try {
      token = await this.#ctx.accounts.getAccessToken(this.#account.id);
    } catch (err) {
      if (err instanceof AccountAuthError)
        throw new SendError("Google 계정을 다시 연결해야 합니다", true);
      throw err;
    }
    const base = this.#ctx.accounts.endpoints().googleApi.replace(/\/$/, "");
    const res = await this.#fetch(`${base}/gmail/v1/users/me/messages/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        raw: raw.withBcc.toString("base64url"),
        ...(this.#threadId === null ? {} : { threadId: this.#threadId }),
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 401 || res.status === 403) {
      await this.#ctx.accounts.reportAuthFailure(this.#account.id, `Gmail API ${res.status}`);
      throw new SendError(`Gmail이 발송을 거절했습니다 (${res.status})`, true);
    }
    if (!res.ok) throw new SendError(`Gmail API 오류 ${res.status}`);
    const body = gmailSendResponse.safeParse(await res.json().catch(() => null));
    return { savedToSent: true, providerId: body.success ? body.data.id : null };
  }
}

export function smtpTransportOptions(login: ServerLogin) {
  const { endpoint, auth } = login;
  return {
    host: endpoint.host.replace(/^\[|\]$/g, ""),
    port: endpoint.port,
    secure: endpoint.security === "tls",
    requireTLS: endpoint.security === "starttls",
    ignoreTLS: endpoint.security === "none",
    auth:
      "accessToken" in auth
        ? { type: "OAuth2" as const, user: auth.user, accessToken: auth.accessToken }
        : { user: auth.user, pass: auth.pass },
    connectionTimeout: 30_000,
    greetingTimeout: 20_000,
    socketTimeout: 120_000,
    logger: false,
  };
}

export class SmtpSender implements MailSender {
  readonly kind = "smtp" as const;
  readonly #ctx: ModuleContext;
  readonly #account: AccountInfo;

  constructor(ctx: ModuleContext, account: AccountInfo) {
    this.#ctx = ctx;
    this.#account = account;
  }

  async send(raw: { withoutBcc: Buffer }, envelope: SendEnvelope): Promise<SendOutcome> {
    let login: ServerLogin | null;
    try {
      login = await smtpLogin(this.#ctx, this.#account);
    } catch (err) {
      if (err instanceof AccountAuthError) throw new SendError("계정을 다시 연결해야 합니다", true);
      throw err;
    }
    if (login === null) throw new SendError("이 계정에는 SMTP 설정이 없습니다");
    const transport = createTransport(smtpTransportOptions(login));
    try {
      const info = await transport.sendMail({
        envelope: { from: envelope.from, to: envelope.to },
        raw: raw.withoutBcc,
      });
      return {
        savedToSent: false,
        providerId: typeof info.messageId === "string" ? info.messageId : null,
      };
    } catch (err) {
      if (isAuthFailure(err)) {
        if (this.#account.kind === "google" || this.#account.kind === "microsoft")
          await this.#ctx.accounts.reportAuthFailure(this.#account.id, "SMTP 로그인 거절");
        throw new SendError("SMTP 서버가 로그인을 거절했습니다", true);
      }
      throw new SendError(`SMTP 발송 실패: ${errorText(err)}`);
    } finally {
      transport.close();
    }
  }
}

const mailgunResponse = z.object({
  id: z.string().max(300).optional(),
  message: z.string().max(500).optional(),
});

export class MailgunApiSender implements MailSender {
  readonly kind = "mailgun-api" as const;
  readonly #ctx: ModuleContext;
  readonly #account: AccountInfo;
  readonly #fetch: FetchFn;

  constructor(ctx: ModuleContext, account: AccountInfo, fetchFn: FetchFn) {
    this.#ctx = ctx;
    this.#account = account;
    this.#fetch = fetchFn;
  }

  async send(raw: { withoutBcc: Buffer }, envelope: SendEnvelope): Promise<SendOutcome> {
    const cfg = mailgunConfigSchema.safeParse(this.#account.config);
    if (!cfg.success) throw new SendError("Mailgun 설정 형식 오류");
    const cred = await this.#ctx.accounts.getCredentials(this.#account.id);
    if (cred?.kind !== "mailgun") throw new SendError("Mailgun API 키가 없습니다");
    const base = this.#ctx.accounts.endpoints().mail.mailgunApi[cfg.data.region].replace(/\/$/, "");
    const form = new FormData();
    form.set("to", envelope.to.join(","));
    form.set(
      "message",
      new Blob([new Uint8Array(raw.withoutBcc)], { type: "message/rfc822" }),
      "message.mime",
    );
    const res = await this.#fetch(
      `${base}/v3/${encodeURIComponent(cfg.data.domain)}/messages.mime`,
      {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`api:${cred.secret}`).toString("base64")}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (res.status === 401) throw new SendError("Mailgun API 키가 올바르지 않습니다", true);
    if (!res.ok) throw new SendError(`Mailgun 오류 ${res.status}`);
    const body = mailgunResponse.safeParse(await res.json().catch(() => null));
    return { savedToSent: false, providerId: body.success ? (body.data.id ?? null) : null };
  }
}

/** Identity의 sendVia가 이 계정으로 가능한가 */
export function sendKindsFor(account: AccountInfo): SendKind[] {
  if (account.kind === "google")
    return account.services.includes("send") ? ["gmail-alias", "smtp"] : [];
  if (account.kind === "microsoft") return account.services.includes("send") ? ["smtp"] : [];
  if (account.kind === "imap") return account.services.includes("send") ? ["smtp"] : [];
  if (account.kind === "mailgun")
    return account.config["method"] === "api" ? ["mailgun-api"] : ["smtp"];
  return [];
}
