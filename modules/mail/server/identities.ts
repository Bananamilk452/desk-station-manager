import { and, asc, eq, mailIdentities, sql } from "@desk/db/mail";
import type { AccountInfo } from "@desk/shared";
import { z } from "zod";
import type { Identity, IdentityInput, SendAccount, SendKind, SentCopy } from "../shared/types.ts";
import { isMailAccount } from "./connect.ts";
import { sanitizeHtml } from "./sanitize.ts";
import { sendKindsFor } from "./senders.ts";
import { MailError, type MailService } from "./service.ts";
import type { MessageRow } from "./store.ts";

// 발신 신원 (SPEC 7.6 SendIdentity, T4.15, T4.16, T4.20, ADR 025)

export type IdentityRow = typeof mailIdentities.$inferSelect;

const SEND_KINDS: readonly string[] = ["gmail-alias", "smtp", "mailgun-api"];
const SENT_COPIES: readonly string[] = ["append", "bcc", "none"];
const isSendKind = (v: string): v is SendKind => SEND_KINDS.includes(v);
const isSentCopy = (v: string): v is SentCopy => SENT_COPIES.includes(v);

/** Gmail sendAs.list 응답 (외부 경계, zod 검증) */
const sendAsSchema = z.object({
  sendAs: z
    .array(
      z.object({
        sendAsEmail: z.string().max(320),
        displayName: z.string().max(200).optional(),
        signature: z.string().max(100_000).optional(),
        isPrimary: z.boolean().optional(),
        isDefault: z.boolean().optional(),
        verificationStatus: z.string().max(40).optional(),
        smtpMsa: z
          .object({ host: z.string().max(253) })
          .partial()
          .optional(),
      }),
    )
    .max(500)
    .default([]),
});

export class IdentityService {
  readonly #svc: MailService;

  constructor(svc: MailService) {
    this.#svc = svc;
  }

  get #db() {
    return this.#svc.ctx.db;
  }

  async rows(): Promise<IdentityRow[]> {
    return this.#db.select().from(mailIdentities).orderBy(asc(mailIdentities.address));
  }

  async row(id: string): Promise<IdentityRow | null> {
    if (!z.uuid().safeParse(id).success) return null;
    const [r] = await this.#db.select().from(mailIdentities).where(eq(mailIdentities.id, id));
    return r ?? null;
  }

  toIdentity(r: IdentityRow, accounts: AccountInfo[]): Identity {
    const acc = accounts.find((a) => a.id === r.sendAccountId);
    return {
      id: r.id,
      address: r.address,
      displayName: r.displayName,
      signature: r.signature,
      receiveAccountId: r.receiveAccountId,
      sendVia: { kind: isSendKind(r.sendKind) ? r.sendKind : "smtp", accountId: r.sendAccountId },
      sentCopy: isSentCopy(r.sentCopy) ? r.sentCopy : "none",
      isDefault: r.isDefault,
      auto: r.auto,
      verification: r.verification,
      sendAccountLabel:
        acc === undefined
          ? "(없는 계정)"
          : `${acc.label}${acc.identity ? ` · ${acc.identity}` : ""}`,
    };
  }

  async list(): Promise<{
    items: Identity[];
    sendAccounts: SendAccount[];
    receiveAccounts: Array<{ id: string; label: string }>;
  }> {
    await this.ensureDefaults();
    const accounts = await this.#svc.ctx.accounts.list();
    const rows = await this.rows();
    const sendAccounts: SendAccount[] = [];
    for (const a of accounts) {
      const kinds = sendKindsFor(a);
      if (kinds.length === 0 || a.kind === "dav") continue;
      sendAccounts.push({ id: a.id, kind: a.kind, label: a.label, identity: a.identity, kinds });
    }
    return {
      items: rows.map((r) => this.toIdentity(r, accounts)),
      sendAccounts,
      receiveAccounts: accounts
        .filter(isMailAccount)
        .map((a) => ({ id: a.id, label: `${a.label}${a.identity ? ` · ${a.identity}` : ""}` })),
    };
  }

  /** 보내기 기능이 있는 메일 계정마다 그 주소의 기본 Identity를 만든다 */
  async ensureDefaults(): Promise<void> {
    const accounts = await this.#svc.ctx.accounts.list();
    const rows = await this.rows();
    let hasDefault = rows.some((r) => r.isDefault);
    for (const a of accounts) {
      if (!isMailAccount(a) || !a.services.includes("send") || a.identity === null) continue;
      if (!a.identity.includes("@")) continue;
      const address = a.identity.toLowerCase();
      if (rows.some((r) => r.sendAccountId === a.id && r.address.toLowerCase() === address))
        continue;
      const [created] = await this.#db
        .insert(mailIdentities)
        .values({
          address,
          displayName: "",
          receiveAccountId: a.id,
          sendKind: a.kind === "google" ? "gmail-alias" : "smtp",
          sendAccountId: a.id,
          // 일반 IMAP 서버는 SMTP로 보낸 메일을 보낸편지함에 남기지 않는 경우가 많다
          sentCopy: a.kind === "imap" ? "append" : "none",
          isDefault: !hasDefault,
          auto: true,
          verification: a.kind === "google" ? "accepted" : null,
        })
        .returning();
      if (created !== undefined) rows.push(created);
      hasDefault = true;
    }
  }

  async #validate(input: IdentityInput): Promise<void> {
    const send = await this.#svc.ctx.accounts.get(input.sendVia.accountId);
    if (send === null) throw new MailError("invalid", "보내는 계정을 찾을 수 없습니다");
    if (!sendKindsFor(send).includes(input.sendVia.kind))
      throw new MailError("invalid", "이 계정으로는 고른 방식으로 보낼 수 없습니다");
    if (input.receiveAccountId !== null) {
      const recv = await this.#svc.ctx.accounts.get(input.receiveAccountId);
      if (recv === null || !isMailAccount(recv))
        throw new MailError("invalid", "답장을 받을 계정은 메일 계정이어야 합니다");
    }
    if (input.sendVia.kind === "gmail-alias" && input.sentCopy !== "none")
      throw new MailError(
        "invalid",
        "Gmail 경유 발송은 Gmail이 보낸편지함에 남기므로 사본 설정이 필요 없습니다",
      );
  }

  #values(input: IdentityInput) {
    return {
      address: input.address.toLowerCase(),
      displayName: input.displayName,
      signature: sanitizeHtml(input.signature, { mode: "compose" }).html,
      receiveAccountId: input.receiveAccountId,
      sendKind: input.sendVia.kind,
      sendAccountId: input.sendVia.accountId,
      sentCopy: input.sentCopy,
      isDefault: input.isDefault,
    };
  }

  async #clearDefault() {
    await this.#db.update(mailIdentities).set({ isDefault: false });
  }

  async create(input: IdentityInput): Promise<IdentityRow> {
    await this.#validate(input);
    if (input.isDefault) await this.#clearDefault();
    const [r] = await this.#db.insert(mailIdentities).values(this.#values(input)).returning();
    if (r === undefined) throw new Error("Identity를 만들지 못했습니다");
    return r;
  }

  async update(id: string, input: IdentityInput): Promise<IdentityRow> {
    const prev = await this.row(id);
    if (prev === null) throw new MailError("not_found", "Identity를 찾을 수 없습니다");
    await this.#validate(input);
    if (input.isDefault) await this.#clearDefault();
    const [r] = await this.#db
      .update(mailIdentities)
      .set({ ...this.#values(input), auto: false, updatedAt: sql`now()` })
      .where(eq(mailIdentities.id, id))
      .returning();
    if (r === undefined) throw new MailError("not_found", "Identity를 찾을 수 없습니다");
    return r;
  }

  async remove(id: string): Promise<void> {
    const prev = await this.row(id);
    if (prev === null) throw new MailError("not_found", "Identity를 찾을 수 없습니다");
    await this.#db.delete(mailIdentities).where(eq(mailIdentities.id, id));
  }

  /**
   * T4.16 방식 A: Gmail "다른 주소로 보내기" 별칭을 가져와 Identity로 만든다 (sendAs.list).
   * 별칭에 외부 SMTP(smtpMsa, 예: Mailgun)가 있으면 Gmail이 그쪽으로 릴레이한다 (R9, ADR 025).
   */
  async importGmail(accountId: string) {
    const account = await this.#svc.account(accountId);
    if (account.kind !== "google" || !account.services.includes("send"))
      throw new MailError("invalid", "메일 기능이 연결된 Google 계정만 별칭을 가져올 수 있습니다");
    const token = await this.#svc.ctx.accounts.getAccessToken(account.id).catch(() => {
      throw new MailError("reauth", "Google 계정을 다시 연결해야 합니다");
    });
    const base = this.#svc.ctx.accounts.endpoints().googleApi.replace(/\/$/, "");
    const res = await this.#svc.fetch(`${base}/gmail/v1/users/me/settings/sendAs`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403) {
      await this.#svc.ctx.accounts.reportAuthFailure(account.id, `Gmail API ${res.status}`);
      throw new MailError("reauth", "Gmail이 별칭 조회를 거절했습니다. 계정을 다시 연결하세요.");
    }
    if (!res.ok) throw new MailError("unavailable", `Gmail API 오류 ${res.status}`);
    const parsed = sendAsSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new MailError("unavailable", "Gmail 별칭 응답 형식 오류");
    const existing = await this.rows();
    const imported: Array<{
      address: string;
      verification: string | null;
      smtpHost: string | null;
    }> = [];
    for (const s of parsed.data.sendAs) {
      const address = s.sendAsEmail.toLowerCase();
      if (!z.email().safeParse(address).success) continue;
      const verification = s.isPrimary === true ? "accepted" : (s.verificationStatus ?? null);
      const values = {
        address,
        displayName: (s.displayName ?? "").replace(/[\r\n]/g, " ").slice(0, 200),
        signature: sanitizeHtml(s.signature ?? "", { mode: "compose" }).html,
        receiveAccountId: account.id,
        sendKind: "gmail-alias",
        sendAccountId: account.id,
        sentCopy: "none",
        verification,
      };
      const prev = existing.find(
        (r) => r.sendAccountId === account.id && r.address.toLowerCase() === address,
      );
      if (prev === undefined)
        await this.#db.insert(mailIdentities).values({ ...values, isDefault: false, auto: false });
      else
        await this.#db
          .update(mailIdentities)
          .set({ ...values, updatedAt: sql`now()` })
          .where(and(eq(mailIdentities.id, prev.id)));
      imported.push({ address, verification, smtpHost: s.smtpMsa?.host ?? null });
    }
    return { imported };
  }

  async ownAddresses(): Promise<Set<string>> {
    const out = new Set<string>();
    for (const r of await this.rows()) out.add(r.address.toLowerCase());
    for (const a of await this.#svc.mailAccounts())
      if (a.identity !== null) out.add(a.identity.toLowerCase());
    return out;
  }

  async defaultRow(): Promise<IdentityRow | null> {
    await this.ensureDefaults();
    const rows = await this.rows();
    return rows.find((r) => r.isDefault) ?? rows[0] ?? null;
  }

  /**
   * T4.20: 답장/전달할 때의 From. 원본을 받은 주소(To/Cc/Delivered-To)와 일치하는 Identity,
   * 없으면 원본 계정의 기본 Identity, 그것도 없으면 전체 기본값.
   */
  async pickForReply(src: MessageRow, deliveredTo: string[]): Promise<IdentityRow | null> {
    await this.ensureDefaults();
    const rows = await this.rows();
    const addresses = [...src.to, ...src.cc].map((a) => a.address.toLowerCase());
    addresses.push(...deliveredTo.map((d) => d.toLowerCase()));
    const exact = rows.find((r) => addresses.includes(r.address.toLowerCase()));
    if (exact !== undefined) return exact;
    const sameAccount = rows
      .filter((r) => r.receiveAccountId === src.accountId || r.sendAccountId === src.accountId)
      .toSorted(
        (a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(b.auto) - Number(a.auto),
      );
    return sameAccount[0] ?? rows.find((r) => r.isDefault) ?? rows[0] ?? null;
  }
}
