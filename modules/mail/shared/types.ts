import { z } from "zod";

// 메일 API 형식 (SPEC 7.6, ADR 023~025). 서버 응답과 웹이 함께 쓴다.

export const SPECIAL_USES = [
  "inbox",
  "sent",
  "drafts",
  "trash",
  "junk",
  "archive",
  "all",
  "flagged",
] as const;
export type SpecialUse = (typeof SPECIAL_USES)[number];

/** 주소 하나. 표시 이름에 줄바꿈이 있으면 거부한다 (헤더 주입, T4.14) */
export const addressSchema = z.object({
  name: z
    .string()
    .max(200)
    .refine((v) => !/[\r\n\0]/.test(v), "이름에 줄바꿈을 쓸 수 없습니다")
    .default(""),
  address: z.email({ message: "이메일 주소 형식이 올바르지 않습니다" }).max(320),
});
export type Address = z.infer<typeof addressSchema>;

export const folderSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  path: z.string(),
  name: z.string(),
  delimiter: z.string().nullable(),
  specialUse: z.enum(SPECIAL_USES).nullable(),
  unread: z.number(),
  total: z.number(),
  syncedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type Folder = z.infer<typeof folderSchema>;

export const mailAccountSchema = z.object({
  id: z.string(),
  kind: z.enum(["google", "microsoft", "imap"]),
  label: z.string(),
  identity: z.string().nullable(),
  status: z.enum(["ok", "reauth", "error"]),
  lastError: z.string().nullable(),
  folders: z.array(folderSchema),
});
export type MailAccount = z.infer<typeof mailAccountSchema>;

export const accountsResponseSchema = z.object({
  accounts: z.array(mailAccountSchema),
  /** 메일 기능이 없는 계정도 포함한 연결 수 (빈 화면 안내용) */
  connected: z.number(),
});

const looseAddress = z.object({ name: z.string(), address: z.string() });

export const messageSummarySchema = z.object({
  id: z.string(),
  accountId: z.string(),
  folderId: z.string(),
  subject: z.string(),
  from: z.array(looseAddress),
  to: z.array(looseAddress),
  date: z.string(),
  seen: z.boolean(),
  flagged: z.boolean(),
  answered: z.boolean(),
  hasAttachments: z.boolean(),
  snippet: z.string().nullable(),
});
export type MessageSummary = z.infer<typeof messageSummarySchema>;

export const messageListSchema = z.object({
  items: z.array(messageSummarySchema),
  /** 다음 페이지 커서 (없으면 끝) */
  next: z.string().nullable(),
});
export type MessageList = z.infer<typeof messageListSchema>;

export const attachmentInfoSchema = z.object({
  index: z.number(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number(),
  inline: z.boolean(),
});
export type AttachmentInfo = z.infer<typeof attachmentInfoSchema>;

export const messageDetailSchema = messageSummarySchema.extend({
  cc: z.array(looseAddress),
  replyTo: z.array(looseAddress),
  messageId: z.string().nullable(),
  /** 정화한 HTML 문서 본문 (ADR 024) */
  html: z.string(),
  /** 차단한 원격 리소스 수 */
  blockedRemote: z.number(),
  remoteAllowed: z.boolean(),
  attachments: z.array(attachmentInfoSchema),
});
export type MessageDetail = z.infer<typeof messageDetailSchema>;

export const MESSAGE_ACTIONS = [
  "seen",
  "unseen",
  "flag",
  "unflag",
  "move",
  "trash",
  "delete",
] as const;
export type MessageAction = (typeof MESSAGE_ACTIONS)[number];

export const actionInputSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(500),
    action: z.enum(MESSAGE_ACTIONS),
    /** move 대상 폴더 */
    folderId: z.uuid().optional(),
    /** delete(영구 삭제)는 확인 단계를 거쳐야 한다 (SPEC 10절 8항) */
    confirm: z.literal(true).optional(),
  })
  .refine((v) => v.action !== "move" || v.folderId !== undefined, {
    message: "이동할 폴더를 고르세요",
    path: ["folderId"],
  })
  .refine((v) => v.action !== "delete" || v.confirm === true, {
    message: "영구 삭제는 확인이 필요합니다",
    path: ["confirm"],
  });
export type ActionInput = z.infer<typeof actionInputSchema>;

// ── 발신 신원 (ADR 025) ──

export const SEND_KINDS = ["gmail-alias", "smtp", "mailgun-api"] as const;
export type SendKind = (typeof SEND_KINDS)[number];
export const SENT_COPIES = ["append", "bcc", "none"] as const;
export type SentCopy = (typeof SENT_COPIES)[number];

export const identitySchema = z.object({
  id: z.string(),
  address: z.string(),
  displayName: z.string(),
  signature: z.string(),
  receiveAccountId: z.string().nullable(),
  sendVia: z.object({ kind: z.enum(SEND_KINDS), accountId: z.string() }),
  sentCopy: z.enum(SENT_COPIES),
  isDefault: z.boolean(),
  auto: z.boolean(),
  verification: z.string().nullable(),
  /** 보내는 계정 이름 (표시용) */
  sendAccountLabel: z.string(),
});
export type Identity = z.infer<typeof identitySchema>;

export const identityInputSchema = z.object({
  address: z.email().max(320),
  displayName: z
    .string()
    .trim()
    .max(200)
    .refine((v) => !/[\r\n\0]/.test(v), "이름에 줄바꿈을 쓸 수 없습니다")
    .default(""),
  signature: z.string().max(20_000).default(""),
  receiveAccountId: z.uuid().nullable().default(null),
  sendVia: z.object({ kind: z.enum(SEND_KINDS), accountId: z.uuid() }),
  sentCopy: z.enum(SENT_COPIES).default("none"),
  isDefault: z.boolean().default(false),
});
export type IdentityInput = z.infer<typeof identityInputSchema>;

/** 보내기에 쓸 수 있는 계정 (Identity 편집 화면용) */
export const sendAccountSchema = z.object({
  id: z.string(),
  kind: z.enum(["google", "microsoft", "imap", "mailgun"]),
  label: z.string(),
  identity: z.string().nullable(),
  kinds: z.array(z.enum(SEND_KINDS)),
});
export type SendAccount = z.infer<typeof sendAccountSchema>;

export const identitiesResponseSchema = z.object({
  items: z.array(identitySchema),
  sendAccounts: z.array(sendAccountSchema),
  receiveAccounts: z.array(z.object({ id: z.string(), label: z.string() })),
});

export const gmailImportResultSchema = z.object({
  imported: z.array(
    z.object({
      address: z.string(),
      verification: z.string().nullable(),
      /** 별칭이 쓰는 외부 SMTP 호스트 (Mailgun 등). 없으면 Gmail이 직접 보낸다 */
      smtpHost: z.string().nullable(),
    }),
  ),
});

// ── 초안/작성 (ADR 025) ──

export const COMPOSE_MODES = ["new", "reply", "replyAll", "forward"] as const;
export type ComposeMode = (typeof COMPOSE_MODES)[number];

export const draftAttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number(),
  mime: z.string(),
  source: z.enum(["upload", "file", "original"]),
});

export const draftSchema = z.object({
  id: z.string(),
  identityId: z.string().nullable(),
  mode: z.enum(COMPOSE_MODES),
  sourceMessageId: z.string().nullable(),
  to: z.array(looseAddress),
  cc: z.array(looseAddress),
  bcc: z.array(looseAddress),
  subject: z.string(),
  html: z.string(),
  attachments: z.array(draftAttachmentSchema),
  updatedAt: z.string(),
});
export type Draft = z.infer<typeof draftSchema>;

export const draftCreateSchema = z.object({
  mode: z.enum(COMPOSE_MODES).default("new"),
  sourceMessageId: z.uuid().optional(),
  to: z.array(addressSchema).max(100).optional(),
});

const MAX_SUBJECT = 998;
export const draftPatchSchema = z.object({
  identityId: z.uuid().nullable().optional(),
  to: z.array(addressSchema).max(100).optional(),
  cc: z.array(addressSchema).max(100).optional(),
  bcc: z.array(addressSchema).max(100).optional(),
  subject: z
    .string()
    .max(MAX_SUBJECT)
    .refine((v) => !/[\r\n\0]/.test(v), "제목에 줄바꿈을 쓸 수 없습니다")
    .optional(),
  html: z
    .string()
    .max(5 * 1024 * 1024)
    .optional(),
});
export type DraftPatch = z.infer<typeof draftPatchSchema>;

export const sendResultSchema = z.object({
  ok: z.literal(true),
  messageId: z.string(),
  via: z.enum(SEND_KINDS),
  savedToSent: z.boolean(),
});
export type SendResult = z.infer<typeof sendResultSchema>;

/** 메일 주소 문자열 → 주소 목록 (`이름 <a@b>`, 쉼표 구분). 형식이 틀린 항목은 invalid로 */
export function splitAddresses(input: string): { valid: Address[]; invalid: string[] } {
  const valid: Address[] = [];
  const invalid: string[] = [];
  for (const raw of input.split(/[,;]/)) {
    const part = raw.trim();
    if (part === "") continue;
    const m = /^(.*?)\s*<([^<>\s]+)>$/.exec(part);
    const name = (m?.[1] ?? "").replace(/^"|"$/g, "").trim();
    const address = (m?.[2] ?? part).trim();
    const parsed = addressSchema.safeParse({ name, address });
    if (parsed.success) valid.push(parsed.data);
    else invalid.push(part);
  }
  return { valid, invalid };
}

export function formatAddress(a: { name: string; address: string }): string {
  return a.name === "" ? a.address : `${a.name} <${a.address}>`;
}
