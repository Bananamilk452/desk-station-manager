import { simpleParser, type AddressObject, type Attachment } from "mailparser";
import type { AttachmentInfo } from "../shared/types.ts";
import { cleanAddresses, normalizeMessageId, parseReferences, safeFilename } from "./ids.ts";
import { htmlToText, snippetOf, textToHtml } from "./sanitize.ts";

// 원문(RFC 822) 파싱 (T4.4). mailparser가 MIME/문자셋/첨부를 처리하고, cid 링크는 정화기가 직접 바꾸도록 남긴다.

export interface ParsedMessage {
  subject: string;
  from: Array<{ name: string; address: string }>;
  to: Array<{ name: string; address: string }>;
  cc: Array<{ name: string; address: string }>;
  replyTo: Array<{ name: string; address: string }>;
  /** Delivered-To / X-Original-To (답장 Identity 선택용) */
  deliveredTo: string[];
  date: Date | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  /** 정화 전 HTML (평문 메일은 평문을 HTML로 바꾼 것) */
  rawHtml: string;
  text: string;
  attachments: Attachment[];
}

function addrs(v: AddressObject | AddressObject[] | undefined) {
  const list = v === undefined ? [] : Array.isArray(v) ? v : [v];
  const flat: Array<{ name?: string; address?: string }> = [];
  for (const o of list)
    for (const a of o.value) {
      if (a.group !== undefined) flat.push(...a.group);
      else flat.push(a);
    }
  return cleanAddresses(flat);
}

function headerStrings(headers: Map<string, unknown>, key: string): string[] {
  const v = headers.get(key);
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  const out: string[] = [];
  for (const x of list) {
    if (typeof x === "string") out.push(x.trim().toLowerCase());
    else if (typeof x === "object" && x !== null && "text" in x && typeof x.text === "string")
      out.push(
        x.text
          .replace(/^.*<|>.*$/g, "")
          .trim()
          .toLowerCase(),
      );
  }
  return out;
}

export async function parseMessage(source: Buffer): Promise<ParsedMessage> {
  const m = await simpleParser(source, { keepCidLinks: true, skipTextToHtml: true });
  const text = m.text ?? "";
  const html = typeof m.html === "string" && m.html.trim() !== "" ? m.html : textToHtml(text);
  return {
    subject: (m.subject ?? "").replace(/[\r\n]+/g, " "),
    from: addrs(m.from),
    to: addrs(m.to),
    cc: addrs(m.cc),
    replyTo: addrs(m.replyTo),
    deliveredTo: [
      ...headerStrings(m.headers, "delivered-to"),
      ...headerStrings(m.headers, "x-original-to"),
    ],
    date: m.date ?? null,
    messageId: normalizeMessageId(m.messageId),
    inReplyTo: normalizeMessageId(m.inReplyTo),
    references: parseReferences(m.references),
    rawHtml: html,
    text: text === "" && typeof m.html === "string" ? htmlToText(m.html) : text,
    attachments: m.attachments,
  };
}

/** 본문에 끼워 넣은 이미지(cid, multipart/related)는 첨부 목록에서 뺀다 */
export function isInline(a: Attachment): boolean {
  return a.related === true || (a.contentDisposition === "inline" && a.cid !== undefined);
}

export function attachmentInfos(p: ParsedMessage): AttachmentInfo[] {
  return p.attachments.map((a, index) => ({
    index,
    filename: safeFilename(a.filename, `attachment-${index + 1}`),
    contentType: a.contentType.slice(0, 200),
    size: a.size,
    inline: isInline(a),
  }));
}

const MAX_INLINE_TOTAL = 10 * 1024 * 1024;
const CID_IMAGE = /^image\/(png|jpe?g|gif|webp|bmp|avif)$/i;

/** cid → data: URI 해석기 (합계 10MB, 래스터 이미지만) */
export function cidResolver(p: ParsedMessage): (cid: string) => string | null {
  let used = 0;
  const map = new Map<string, Attachment>();
  for (const a of p.attachments) if (a.cid !== undefined) map.set(a.cid.toLowerCase(), a);
  return (cid) => {
    const a = map.get(cid.toLowerCase());
    if (a === undefined || !CID_IMAGE.test(a.contentType)) return null;
    if (used + a.size > MAX_INLINE_TOTAL) return null;
    used += a.size;
    return `data:${a.contentType.toLowerCase()};base64,${a.content.toString("base64")}`;
  };
}

export function snippetFromParsed(p: ParsedMessage): string {
  return snippetOf(p.text);
}
