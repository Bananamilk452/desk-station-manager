import { z } from "zod";
import type { SpecialUse } from "../shared/types.ts";

// 외부 식별자 정규화/검증 (T4.14, SPEC 10절 10항, ADR 023).
// 메일 서버가 준 값(폴더 이름, UID, Message-ID, 주소, 파일 이름)은 그대로 믿지 않는다.

export class MailIdError extends Error {
  override name = "MailIdError";
}

/** 32비트 부호 없는 양의 정수만 UID로 받는다 (RFC 3501 nz-number) */
export function checkUid(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 0xffff_ffff)
    throw new MailIdError("UID 형식이 올바르지 않습니다");
  return value;
}

/** UID 목록을 IMAP sequence-set 문자열로. 모두 검사한다. */
export function uidSet(uids: readonly number[]): string {
  if (uids.length === 0) throw new MailIdError("UID가 없습니다");
  return [...new Set(uids.map(checkUid))].toSorted((a, b) => a - b).join(",");
}

/**
 * 서버가 알려 준 메일함 경로. 제어 문자(NUL, CR, LF 등)가 있거나 너무 길면 쓰지 않는다.
 * IMAP 수정 UTF-7은 ImapFlow가 이미 풀었으므로 여기서는 유니코드 NFC로 맞추기만 한다.
 */
export function normalizeMailboxPath(value: unknown): string {
  if (typeof value !== "string") throw new MailIdError("메일함 이름이 문자열이 아닙니다");
  const v = value.normalize("NFC");
  if (v === "" || v.length > 1000) throw new MailIdError("메일함 이름 길이가 올바르지 않습니다");
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) throw new MailIdError("메일함 이름에 제어 문자가 있습니다");
  return v;
}

/** 폴더 이름 표시용 (마지막 구간) */
export function folderName(path: string, delimiter: string | null): string {
  if (path.toUpperCase() === "INBOX") return "받은편지함";
  if (delimiter === null || delimiter === "") return path;
  return path.split(delimiter).at(-1) ?? path;
}

const SPECIAL: Record<string, SpecialUse> = {
  "\\inbox": "inbox",
  "\\sent": "sent",
  "\\drafts": "drafts",
  "\\trash": "trash",
  "\\junk": "junk",
  "\\archive": "archive",
  "\\all": "all",
  "\\flagged": "flagged",
};

export function specialUseOf(flag: string | undefined, path: string): SpecialUse | null {
  if (path.toUpperCase() === "INBOX") return "inbox";
  if (flag === undefined) return null;
  return SPECIAL[flag.toLowerCase()] ?? null;
}

/** Message-ID/In-Reply-To 값 하나: 꺾쇠를 벗기고 공백/제어 문자가 있으면 버린다 */
export function normalizeMessageId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().replace(/^<|>$/g, "");
  if (v === "" || v.length > 500) return null;
  // oxlint-disable-next-line no-control-regex
  if (/[\s<>\u0000-\u001f\u007f]/.test(v)) return null;
  return v;
}

/** References 헤더 → Message-ID 목록 (최대 50개, 뒤쪽 우선) */
export function parseReferences(value: unknown): string[] {
  const parts: string[] = Array.isArray(value)
    ? value.filter((x): x is string => typeof x === "string")
    : typeof value === "string"
      ? (value.match(/<[^<>]+>|[^\s<>]+/g) ?? [])
      : [];
  const out: string[] = [];
  for (const p of parts) {
    const id = normalizeMessageId(p);
    if (id !== null && !out.includes(id)) out.push(id);
  }
  return out.slice(-50);
}

const emailSchema = z.email();
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** 서버/메일이 준 주소. 형식이 틀리면 address를 빈 값으로 두지 않고 버린다. 이름의 제어 문자는 지운다. */
export function cleanAddresses(
  list: ReadonlyArray<{ name?: string | undefined; address?: string | undefined }> | undefined,
): Array<{ name: string; address: string }> {
  const out: Array<{ name: string; address: string }> = [];
  for (const a of list ?? []) {
    const address = (a.address ?? "").trim().toLowerCase();
    if (!emailSchema.safeParse(address).success || address.length > 320) continue;
    const name = (a.name ?? "").replace(CONTROL_CHARS, " ").trim().slice(0, 200);
    out.push({ name, address });
    if (out.length >= 200) break;
  }
  return out;
}

/** 헤더에 넣을 한 줄 문자열 (제목 등). 줄바꿈이 있으면 거부한다. */
export function headerValue(value: string, field: string): string {
  if (/[\r\n\0]/.test(value)) throw new MailIdError(`${field}에 줄바꿈을 쓸 수 없습니다`);
  return value;
}

/**
 * 첨부 파일 이름: 경로 구분자/제어 문자를 지우고 길이를 줄인다. 비면 기본 이름.
 * 다운로드 헤더(Content-Disposition)와 파일 볼륨 저장 양쪽에 쓴다.
 */
export function safeFilename(value: unknown, fallback = "attachment"): string {
  const raw = typeof value === "string" ? value.normalize("NFC") : "";
  const cleaned = raw
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 200);
  return cleaned === "" ? fallback : cleaned;
}

/** RFC 5987 Content-Disposition (`attachment; filename="..."; filename*=UTF-8''...`) */
export function contentDisposition(filename: string, kind: "attachment" | "inline"): string {
  const name = safeFilename(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replaceAll('"', "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** 브라우저에서 바로 열면 위험한 형식은 내려받기 전용으로 바꾼다 */
export function safeDownloadType(contentType: string): string {
  const t = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(t) || t === "application/pdf") return t;
  if (/^(text\/plain|text\/csv)$/.test(t)) return `${t}; charset=utf-8`;
  return "application/octet-stream";
}
