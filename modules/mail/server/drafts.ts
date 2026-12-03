import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { desc, eq, mailDrafts, sql, type DraftAttachment } from "@desk/db/mail";
import { resolveSafePath } from "@desk/module-files/safe-path";
import type { AccountInfo } from "@desk/shared";
import { z } from "zod";
import type { Draft, DraftPatch, SendResult, ComposeMode } from "../shared/types.ts";
import {
  buildMime,
  envelopeOf,
  initialBody,
  MAX_SEND_BYTES,
  newMessageId,
  quoteBlock,
  replyRecipients,
  replySubject,
  validateOutgoing,
  type OutgoingAttachment,
  type OutgoingMessage,
} from "./compose.ts";
import { errorText, isMailAccount } from "./connect.ts";
import { safeFilename, uidSet } from "./ids.ts";
import type { IdentityRow, IdentityService } from "./identities.ts";
import { attachmentInfos } from "./parse.ts";
import { sanitizeHtml } from "./sanitize.ts";
import {
  GmailApiSender,
  MailgunApiSender,
  SendError,
  SmtpSender,
  type MailSender,
} from "./senders.ts";
import { MailError, type MailService } from "./service.ts";
import type { MessageRow } from "./store.ts";

// 초안 자동 저장과 발송 (T4.8~T4.10, T4.19, ADR 025). 발송은 되돌릴 수 없으므로 화면에서 확인을 거친다.

type DraftRow = typeof mailDrafts.$inferSelect;
const MODES: readonly string[] = ["new", "reply", "replyAll", "forward"];
const isMode = (v: string): v is ComposeMode => MODES.includes(v);

export const MAX_ATTACHMENT_BYTES = MAX_SEND_BYTES;

function toDraft(r: DraftRow): Draft {
  return {
    id: r.id,
    identityId: r.identityId,
    mode: isMode(r.mode) ? r.mode : "new",
    sourceMessageId: r.sourceMessageId,
    to: r.to,
    cc: r.cc,
    bcc: r.bcc,
    subject: r.subject,
    html: r.html,
    attachments: r.attachments.map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size,
      mime: a.mime,
      source: a.source,
    })),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const isReply = (m: string) => m === "reply" || m === "replyAll";

export class DraftService {
  readonly #svc: MailService;
  readonly #ids: IdentityService;

  constructor(svc: MailService, ids: IdentityService) {
    this.#svc = svc;
    this.#ids = ids;
  }

  get #db() {
    return this.#svc.ctx.db;
  }

  async #row(id: string): Promise<DraftRow> {
    if (!z.uuid().safeParse(id).success)
      throw new MailError("not_found", "초안을 찾을 수 없습니다");
    const [r] = await this.#db.select().from(mailDrafts).where(eq(mailDrafts.id, id));
    if (r === undefined) throw new MailError("not_found", "초안을 찾을 수 없습니다");
    return r;
  }

  async list(): Promise<Draft[]> {
    const rows = await this.#db
      .select()
      .from(mailDrafts)
      .orderBy(desc(mailDrafts.updatedAt))
      .limit(100);
    return rows.map(toDraft);
  }

  async get(id: string): Promise<Draft> {
    return toDraft(await this.#row(id));
  }

  /** 새 초안. 답장/전달이면 받는 사람, 제목, 인용, From(T4.20), 전달 첨부를 채운다. */
  async create(input: {
    mode: ComposeMode;
    sourceMessageId?: string | undefined;
    to?: Array<{ name: string; address: string }> | undefined;
  }): Promise<Draft> {
    let identity: IdentityRow | null;
    let values: Partial<typeof mailDrafts.$inferInsert> = { to: input.to ?? [] };
    if (input.mode === "new" || input.sourceMessageId === undefined) {
      identity = await this.#ids.defaultRow();
      values = { ...values, html: initialBody(identity?.signature ?? "", "") };
    } else {
      const { row, parsed } = await this.#svc.parsed(input.sourceMessageId);
      identity = await this.#ids.pickForReply(row, parsed.deliveredTo);
      const own = await this.#ids.ownAddresses();
      const rcpt = replyRecipients(
        { from: row.from, to: row.to, cc: row.cc, replyTo: row.replyTo },
        input.mode,
        own,
      );
      // 인용에는 원격 이미지와 cid 이미지를 넣지 않는다 (초안 크기 제한, 추적 방지)
      const srcHtml = sanitizeHtml(parsed.rawHtml, { mode: "view", allowRemote: false }).html;
      const quote = quoteBlock(
        input.mode,
        { from: row.from, to: row.to, cc: row.cc, date: row.date, subject: row.subject },
        srcHtml,
        await this.#svc.ctx.timezone(),
      );
      const attachments: DraftAttachment[] =
        input.mode === "forward"
          ? attachmentInfos(parsed)
              .filter((a) => !a.inline)
              .map((a) => ({
                id: randomUUID(),
                name: a.filename,
                size: a.size,
                mime: a.contentType,
                source: "original" as const,
                messageId: row.id,
                index: a.index,
              }))
          : [];
      values = {
        to: rcpt.to,
        cc: rcpt.cc,
        subject: replySubject(row.subject, input.mode),
        html: initialBody(identity?.signature ?? "", quote),
        sourceMessageId: row.id,
        attachments,
      };
    }
    const [r] = await this.#db
      .insert(mailDrafts)
      .values({ ...values, mode: input.mode, identityId: identity?.id ?? null })
      .returning();
    if (r === undefined) throw new Error("초안을 만들지 못했습니다");
    return toDraft(r);
  }

  /** 자동 저장 (디바운스는 화면이 한다). HTML은 저장할 때 정화한다. */
  async patch(id: string, patch: DraftPatch): Promise<Draft> {
    await this.#row(id);
    if (patch.identityId !== undefined && patch.identityId !== null) {
      if ((await this.#ids.row(patch.identityId)) === null)
        throw new MailError("invalid", "보내는 주소를 찾을 수 없습니다");
    }
    const [r] = await this.#db
      .update(mailDrafts)
      .set({
        ...(patch.identityId === undefined ? {} : { identityId: patch.identityId }),
        ...(patch.to === undefined ? {} : { to: patch.to }),
        ...(patch.cc === undefined ? {} : { cc: patch.cc }),
        ...(patch.bcc === undefined ? {} : { bcc: patch.bcc }),
        ...(patch.subject === undefined ? {} : { subject: patch.subject }),
        ...(patch.html === undefined
          ? {}
          : { html: sanitizeHtml(patch.html, { mode: "compose" }).html }),
        updatedAt: sql`now()`,
      })
      .where(eq(mailDrafts.id, id))
      .returning();
    if (r === undefined) throw new MailError("not_found", "초안을 찾을 수 없습니다");
    return toDraft(r);
  }

  async remove(id: string): Promise<void> {
    await this.#row(id);
    await this.#db.delete(mailDrafts).where(eq(mailDrafts.id, id));
    await rm(this.#svc.store.draftDir(id), { recursive: true, force: true });
  }

  async #addAttachment(r: DraftRow, att: DraftAttachment): Promise<Draft> {
    const total = r.attachments.reduce((s, a) => s + a.size, 0) + att.size;
    if (total > MAX_ATTACHMENT_BYTES)
      throw new MailError("invalid", "첨부는 합쳐서 25MB까지 넣을 수 있습니다");
    const [next] = await this.#db
      .update(mailDrafts)
      .set({ attachments: [...r.attachments, att], updatedAt: sql`now()` })
      .where(eq(mailDrafts.id, r.id))
      .returning();
    if (next === undefined) throw new MailError("not_found", "초안을 찾을 수 없습니다");
    return toDraft(next);
  }

  /** 컴퓨터에서 올린 파일 */
  async addUpload(id: string, name: string, mime: string, body: Buffer): Promise<Draft> {
    const r = await this.#row(id);
    const attId = randomUUID();
    const dir = this.#svc.store.draftDir(id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, attId), body, { mode: 0o600 });
    return this.#addAttachment(r, {
      id: attId,
      name: safeFilename(name),
      size: body.length,
      mime: /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : "application/octet-stream",
      source: "upload",
    });
  }

  /** T4.10: 파일 관리자에서 끌어 온 파일 (files 경로 검증 재사용) */
  async addFile(id: string, virtualPath: string): Promise<Draft> {
    const r = await this.#row(id);
    const root = path.join(this.#svc.ctx.paths.data, "files");
    let resolved;
    try {
      resolved = await resolveSafePath(root, virtualPath, { mustExist: true });
    } catch (err) {
      throw new MailError("invalid", errorText(err));
    }
    const st = await stat(resolved.real);
    if (!st.isFile()) throw new MailError("invalid", "폴더는 첨부할 수 없습니다");
    return this.#addAttachment(r, {
      id: randomUUID(),
      name: safeFilename(path.posix.basename(resolved.virtual)),
      size: st.size,
      mime: mimeOf(resolved.virtual),
      source: "file",
      path: resolved.virtual,
    });
  }

  async removeAttachment(id: string, attId: string): Promise<Draft> {
    const r = await this.#row(id);
    const att = r.attachments.find((a) => a.id === attId);
    if (att === undefined) throw new MailError("not_found", "첨부를 찾을 수 없습니다");
    if (att.source === "upload")
      await rm(path.join(this.#svc.store.draftDir(id), att.id), { force: true });
    const [next] = await this.#db
      .update(mailDrafts)
      .set({ attachments: r.attachments.filter((a) => a.id !== attId), updatedAt: sql`now()` })
      .where(eq(mailDrafts.id, id))
      .returning();
    if (next === undefined) throw new MailError("not_found", "초안을 찾을 수 없습니다");
    return toDraft(next);
  }

  async #content(draftId: string, a: DraftAttachment): Promise<OutgoingAttachment> {
    let content: Buffer;
    if (a.source === "upload") {
      if (!z.uuid().safeParse(a.id).success) throw new MailError("invalid", "첨부 ID 오류");
      content = await readFile(path.join(this.#svc.store.draftDir(draftId), a.id));
    } else if (a.source === "file") {
      const root = path.join(this.#svc.ctx.paths.data, "files");
      const resolved = await resolveSafePath(root, a.path ?? "", { mustExist: true }).catch(() => {
        throw new MailError("invalid", `첨부 파일을 찾을 수 없습니다: ${a.name}`);
      });
      content = await readFile(resolved.real);
    } else {
      const got = await this.#svc.attachment(a.messageId ?? "", a.index ?? -1);
      content = got.content;
    }
    return { filename: safeFilename(a.name), contentType: a.mime, content };
  }

  #sender(identity: IdentityRow, account: AccountInfo): MailSender {
    if (identity.sendKind === "gmail-alias")
      return new GmailApiSender(this.#svc.ctx, account, this.#svc.fetch);
    if (identity.sendKind === "mailgun-api")
      return new MailgunApiSender(this.#svc.ctx, account, this.#svc.fetch);
    return new SmtpSender(this.#svc.ctx, account);
  }

  /** 발송 (확인은 라우트가 요구한다). 결과는 감사 로그와 알림에 남긴다 (T4.8). */
  async send(id: string): Promise<SendResult> {
    const d = await this.#row(id);
    const identity = d.identityId === null ? null : await this.#ids.row(d.identityId);
    if (identity === null) throw new MailError("invalid", "보내는 주소(From)를 고르세요");
    const account = await this.#svc.account(identity.sendAccountId);
    const src: MessageRow | null =
      d.sourceMessageId === null ? null : await this.#svc.store.message(d.sourceMessageId);

    const attachments: OutgoingAttachment[] = [];
    for (const a of d.attachments) attachments.push(await this.#content(d.id, a));
    const msg: OutgoingMessage = {
      from: { name: identity.displayName, address: identity.address },
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject,
      html: sanitizeHtml(d.html, { mode: "compose" }).html,
      inReplyTo: src !== null && isReply(d.mode) ? src.messageId : null,
      references:
        src !== null && isReply(d.mode)
          ? [...src.references, ...(src.messageId === null ? [] : [src.messageId])].slice(-50)
          : [],
      attachments,
      messageId: newMessageId(identity.address),
      date: new Date(),
    };
    try {
      validateOutgoing(msg);
    } catch (err) {
      throw new MailError("invalid", errorText(err));
    }
    const recipients = msg.to.length + msg.cc.length + msg.bcc.length;
    const receive =
      identity.receiveAccountId === null
        ? isMailAccount(account)
          ? account
          : null
        : await this.#svc.ctx.accounts.get(identity.receiveAccountId);
    const extraBcc =
      identity.sentCopy === "bcc" && identity.sendKind !== "gmail-alias" && receive?.identity
        ? [receive.identity]
        : [];
    const withBcc = await buildMime(msg, { keepBcc: true });
    const withoutBcc = await buildMime(msg, { keepBcc: false });
    const sender = this.#sender(identity, account);
    const audit = { via: sender.kind, recipients, attachments: attachments.length };

    let savedToSent = false;
    try {
      const outcome = await sender.send({ withBcc, withoutBcc }, envelopeOf(msg, extraBcc));
      savedToSent = outcome.savedToSent;
    } catch (err) {
      const message = errorText(err);
      await this.#svc.ctx.audit({
        action: "send",
        target: identity.address,
        success: false,
        meta: { ...audit, error: message },
      });
      await this.#svc.ctx
        .notify({
          category: "mail.send",
          title: "메일을 보내지 못했습니다",
          body: `${msg.subject || "(제목 없음)"}: ${message}`,
          link: `/app/mail?draft=${d.id}`,
          severity: "error",
        })
        .catch(() => undefined);
      throw new MailError(
        err instanceof SendError && err.reauth ? "reauth" : "unavailable",
        message,
      );
    }

    // T4.19: 방식 B/C는 보낸편지함에 사본을 IMAP APPEND로 넣는다
    if (
      !savedToSent &&
      identity.sentCopy === "append" &&
      receive !== null &&
      isMailAccount(receive)
    ) {
      savedToSent = await this.#appendSent(receive, withBcc, msg.date);
    }
    if (src !== null && isReply(d.mode)) await this.#markAnswered(src);

    await this.#db.delete(mailDrafts).where(eq(mailDrafts.id, d.id));
    await rm(this.#svc.store.draftDir(d.id), { recursive: true, force: true });
    await this.#svc.ctx.audit({
      action: "send",
      target: identity.address,
      success: true,
      meta: { ...audit, savedToSent },
    });
    await this.#svc.ctx
      .notify({
        category: "mail.send",
        title: "메일을 보냈습니다",
        body: `${msg.subject || "(제목 없음)"} → ${recipients}명`,
        severity: "success",
      })
      .catch(() => undefined);
    if (receive !== null && isMailAccount(receive))
      void this.#svc.syncOne(receive).catch(() => undefined);
    return { ok: true, messageId: msg.messageId, via: sender.kind, savedToSent };
  }

  async #appendSent(account: AccountInfo, raw: Buffer, date: Date): Promise<boolean> {
    const sent = await this.#svc.store.folderBySpecial(account.id, "sent");
    if (sent === null) return false;
    try {
      await this.#svc.pool.with(account, async (c) => {
        const r = await c.append(sent.path, raw, ["\\Seen"], date);
        if (r === false) throw new Error("APPEND 거절");
      });
      return true;
    } catch (err) {
      this.#svc.ctx.logger.warn({ err: errorText(err) }, "sent copy append failed");
      await this.#svc.ctx
        .notify({
          category: "mail.send",
          title: "보냈지만 보낸편지함 사본을 저장하지 못했습니다",
          body: errorText(err),
          severity: "warning",
        })
        .catch(() => undefined);
      return false;
    }
  }

  async #markAnswered(src: MessageRow): Promise<void> {
    try {
      const folder = await this.#svc.store.folder(src.folderId);
      const account = await this.#svc.ctx.accounts.get(src.accountId);
      if (folder === null || account === null) return;
      await this.#svc.pool.with(account, async (c) => {
        const lock = await c.getMailboxLock(folder.path);
        try {
          await c.messageFlagsAdd(uidSet([src.uid]), ["\\Answered"], { uid: true });
        } finally {
          lock.release();
        }
      });
      await this.#svc.store.setFlags(src.id, [...new Set([...src.flags, "\\Answered"])]);
    } catch (err) {
      this.#svc.ctx.logger.warn({ err: errorText(err) }, "mark answered failed");
    }
  }
}

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  hwp: "application/x-hwp",
  ics: "text/calendar",
  vcf: "text/vcard",
};

function mimeOf(name: string): string {
  const ext = name.split(".").at(-1)?.toLowerCase() ?? "";
  return MIME[ext] ?? "application/octet-stream";
}
