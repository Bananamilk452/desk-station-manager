import { randomUUID } from "node:crypto";
import MailComposer from "nodemailer/lib/mail-composer";
import type { ComposeMode } from "../shared/types.ts";
import { headerValue } from "./ids.ts";
import { escapeHtml, htmlToText } from "./sanitize.ts";

// 보낼 메일 만들기 (T4.9, T4.10, ADR 025). MIME은 Nodemailer MailComposer로 한 번만 만들고,
// 같은 내용을 발송/보낸편지함 사본에 쓴다. 헤더 값의 줄바꿈은 거부한다 (T4.14).

export interface Mailbox {
  name: string;
  address: string;
}

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface OutgoingMessage {
  from: Mailbox;
  to: Mailbox[];
  cc: Mailbox[];
  bcc: Mailbox[];
  subject: string;
  /** 정화한 HTML 본문 */
  html: string;
  inReplyTo: string | null;
  references: string[];
  attachments: OutgoingAttachment[];
  messageId: string;
  date: Date;
}

export const MAX_SEND_BYTES = 25 * 1024 * 1024;

export function newMessageId(fromAddress: string): string {
  const domain = /@([A-Za-z0-9.-]+)$/.exec(fromAddress)?.[1] ?? "desk.local";
  return `${randomUUID()}@${domain}`;
}

function checkMailbox(m: Mailbox, field: string): Mailbox {
  headerValue(m.name, field);
  headerValue(m.address, field);
  if (!/^[^\s@<>()",;:]+@[^\s@<>()",;:]+$/.test(m.address))
    throw new Error(`${field} 주소 형식이 올바르지 않습니다`);
  return m;
}

export function validateOutgoing(m: OutgoingMessage): void {
  checkMailbox(m.from, "보내는 사람");
  for (const a of m.to) checkMailbox(a, "받는 사람");
  for (const a of m.cc) checkMailbox(a, "참조");
  for (const a of m.bcc) checkMailbox(a, "숨은 참조");
  if (m.to.length + m.cc.length + m.bcc.length === 0) throw new Error("받는 사람이 없습니다");
  headerValue(m.subject, "제목");
  const total = m.attachments.reduce((s, a) => s + a.content.length, 0) + m.html.length;
  if (total > MAX_SEND_BYTES) throw new Error("첨부를 포함해 25MB를 넘을 수 없습니다");
  for (const a of m.attachments) headerValue(a.filename, "첨부 이름");
}

/** RFC 822 원문. keepBcc는 Gmail API(Bcc 헤더로 받는 사람을 정한다)와 보낸편지함 사본에만 쓴다. */
export async function buildMime(m: OutgoingMessage, opts: { keepBcc: boolean }): Promise<Buffer> {
  validateOutgoing(m);
  const composer = new MailComposer({
    from: m.from,
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    html: m.html,
    text: htmlToText(m.html),
    messageId: `<${m.messageId}>`,
    date: m.date,
    ...(m.inReplyTo === null ? {} : { inReplyTo: `<${m.inReplyTo}>` }),
    ...(m.references.length === 0 ? {} : { references: m.references.map((r) => `<${r}>`) }),
    attachments: m.attachments.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: a.content,
    })),
    // 파일/URL을 MIME 작성기가 직접 읽지 못하게 한다 (경로는 files 검증을 거친 버퍼로만 넘긴다)
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const node = composer.compile();
  node.keepBcc = opts.keepBcc;
  return node.build();
}

/** SMTP 봉투: 받는 사람 = To + Cc + Bcc (중복 제거) */
export function envelopeOf(
  m: OutgoingMessage,
  extraBcc: string[] = [],
): { from: string; to: string[] } {
  const to = [...m.to, ...m.cc, ...m.bcc].map((a) => a.address.toLowerCase());
  for (const b of extraBcc) to.push(b.toLowerCase());
  return { from: m.from.address, to: [...new Set(to)] };
}

// ── 답장/전달 (T4.10) ──

export function replySubject(subject: string, mode: ComposeMode): string {
  const s = subject.trim();
  if (mode === "forward") return /^(fwd?|전달):/i.test(s) ? s : `Fwd: ${s}`;
  if (mode === "reply" || mode === "replyAll") return /^(re|답장):/i.test(s) ? s : `Re: ${s}`;
  return s;
}

interface SourceHeaders {
  from: Mailbox[];
  to: Mailbox[];
  cc: Mailbox[];
  replyTo: Mailbox[];
}

/** 답장 받는 사람. 전체 답장은 원래 받는 사람/참조에서 내 주소를 뺀다. */
export function replyRecipients(
  src: SourceHeaders,
  mode: ComposeMode,
  own: ReadonlySet<string>,
): { to: Mailbox[]; cc: Mailbox[] } {
  if (mode !== "reply" && mode !== "replyAll") return { to: [], cc: [] };
  const primary = src.replyTo.length > 0 ? src.replyTo : src.from;
  const fromMe = primary.every((a) => own.has(a.address.toLowerCase()));
  // 내가 보낸 메일에 답장하면 원래 받는 사람에게 다시 보낸다
  const to = fromMe && src.to.length > 0 ? src.to : primary;
  if (mode === "reply") return { to: dedupe(to), cc: [] };
  const taken = new Set(to.map((a) => a.address.toLowerCase()));
  const cc = [...src.to, ...src.cc].filter((a) => {
    const k = a.address.toLowerCase();
    if (own.has(k) || taken.has(k)) return false;
    taken.add(k);
    return true;
  });
  return { to: dedupe(to), cc };
}

function dedupe(list: Mailbox[]): Mailbox[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    const k = a.address.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const fmt = (a: Mailbox) => (a.name === "" ? a.address : `${a.name} <${a.address}>`);

/**
 * 답장/전달 본문의 인용 부분. srcHtml은 정화한 원본(원격 이미지 차단 상태)이다.
 */
export function quoteBlock(
  mode: ComposeMode,
  src: { from: Mailbox[]; to: Mailbox[]; cc: Mailbox[]; date: Date; subject: string },
  srcHtml: string,
  timezone: string,
): string {
  const when = new Intl.DateTimeFormat("ko-KR", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: timezone,
  }).format(src.date);
  const from = escapeHtml(src.from.map(fmt).join(", "));
  if (mode === "forward") {
    const rows = [
      `보낸 사람: ${from}`,
      `날짜: ${escapeHtml(when)}`,
      `제목: ${escapeHtml(src.subject)}`,
      `받는 사람: ${escapeHtml(src.to.map(fmt).join(", "))}`,
      ...(src.cc.length > 0 ? [`참조: ${escapeHtml(src.cc.map(fmt).join(", "))}`] : []),
    ];
    return `<p>---------- 전달된 메일 ----------<br>${rows.join("<br>")}</p>${srcHtml}`;
  }
  return `<p>${escapeHtml(when)}, ${from} 님이 작성:</p><blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${srcHtml}</blockquote>`;
}

/** 새 초안 본문: 빈 줄 + 서명 + 인용 */
export function initialBody(signature: string, quote: string): string {
  const sig = signature.trim() === "" ? "" : `<p>--</p>${signature}`;
  return `<p></p>${sig}${quote === "" ? "" : `<p></p>${quote}`}`;
}
