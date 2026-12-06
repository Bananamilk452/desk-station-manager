import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { connectedAccounts } from "./accounts.ts";

// 메일 모듈 테이블 (SPEC 5.4 `mail_*`, ADR 023). 모듈은 `@desk/db/mail`로만 가져다 쓴다.
// 모든 행에 account_id가 있고, 연결된 계정을 지우면 함께 지워진다.

export interface MailAddress {
  name: string;
  address: string;
}

export interface DraftAttachment {
  id: string;
  name: string;
  size: number;
  mime: string;
  /** upload: 초안 폴더에 올린 파일, file: 파일 볼륨 경로, original: 원본 메일의 첨부 */
  source: "upload" | "file" | "original";
  path?: string;
  messageId?: string;
  index?: number;
}

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const accountRef = () =>
  uuid("account_id")
    .notNull()
    .references(() => connectedAccounts.id, { onDelete: "cascade" });

export const mailFolders = pgTable(
  "mail_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: accountRef(),
    /** 서버의 메일함 경로 (ImapFlow가 UTF-7을 푼 값) */
    path: text("path").notNull(),
    name: text("name").notNull(),
    delimiter: text("delimiter"),
    /** inbox | sent | drafts | trash | junk | archive | all | flagged | null */
    specialUse: text("special_use"),
    uidValidity: bigint("uid_validity", { mode: "number" }),
    /** 지금까지 받은 가장 큰 UID */
    lastUid: bigint("last_uid", { mode: "number" }).notNull().default(0),
    /** 동기화 범위의 가장 작은 UID (첫 동기화 창) */
    minUid: bigint("min_uid", { mode: "number" }).notNull().default(0),
    highestModseq: text("highest_modseq"),
    total: integer("total").notNull().default(0),
    unread: integer("unread").notNull().default(0),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [unique("mail_folders_account_path").on(t.accountId, t.path)],
);

export const mailMessages = pgTable(
  "mail_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: accountRef(),
    folderId: uuid("folder_id")
      .notNull()
      .references(() => mailFolders.id, { onDelete: "cascade" }),
    uid: bigint("uid", { mode: "number" }).notNull(),
    /** Message-ID 헤더 (꺾쇠 제외) */
    messageId: text("message_id"),
    inReplyTo: text("in_reply_to"),
    references: jsonb("references").$type<string[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    from: jsonb("from").$type<MailAddress[]>().notNull().default([]),
    to: jsonb("to").$type<MailAddress[]>().notNull().default([]),
    cc: jsonb("cc").$type<MailAddress[]>().notNull().default([]),
    replyTo: jsonb("reply_to").$type<MailAddress[]>().notNull().default([]),
    date: timestamp("date", { withTimezone: true }).notNull(),
    size: integer("size").notNull().default(0),
    flags: jsonb("flags").$type<string[]>().notNull().default([]),
    seen: boolean("seen").notNull().default(false),
    flagged: boolean("flagged").notNull().default(false),
    answered: boolean("answered").notNull().default(false),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    snippet: text("snippet"),
    /** 원문을 mail 볼륨에 저장했는가 */
    stored: boolean("stored").notNull().default(false),
    createdAt: createdAt(),
  },
  // 목록은 `ORDER BY date DESC, id DESC`(기본 NULLS FIRST)라 인덱스도 NULLS FIRST로 맞춘다
  (t) => [
    unique("mail_messages_folder_uid").on(t.folderId, t.uid),
    index("mail_messages_folder_date_idx").on(
      t.folderId,
      t.date.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("mail_messages_folder_unread_idx")
      .on(t.folderId, t.date.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.seen} = false`),
    index("mail_messages_account_date_idx").on(t.accountId, t.date),
    index("mail_messages_message_id_idx").on(t.messageId),
  ],
);

/** 발신 신원 (SPEC 7.6 SendIdentity, ADR 025) */
export const mailIdentities = pgTable(
  "mail_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    address: text("address").notNull(),
    displayName: text("display_name").notNull().default(""),
    /** HTML 서명 (정화해서 저장) */
    signature: text("signature").notNull().default(""),
    /** 답장이 도착하는 계정 */
    receiveAccountId: uuid("receive_account_id").references(() => connectedAccounts.id, {
      onDelete: "set null",
    }),
    /** gmail-alias | smtp | mailgun-api */
    sendKind: text("send_kind").notNull(),
    sendAccountId: uuid("send_account_id")
      .notNull()
      .references(() => connectedAccounts.id, { onDelete: "cascade" }),
    /** append | bcc | none */
    sentCopy: text("sent_copy").notNull().default("none"),
    isDefault: boolean("is_default").notNull().default(false),
    /** 계정 연결 시 자동으로 만든 Identity */
    auto: boolean("auto").notNull().default(false),
    /** Gmail 별칭 확인 상태 (accepted | pending), 그 밖에는 null */
    verification: text("verification"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mail_identities_send_account_idx").on(t.sendAccountId)],
);

export const mailDrafts = pgTable(
  "mail_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identityId: uuid("identity_id").references(() => mailIdentities.id, { onDelete: "set null" }),
    /** new | reply | replyAll | forward */
    mode: text("mode").notNull().default("new"),
    /** 답장/전달 원본 */
    sourceMessageId: uuid("source_message_id").references(() => mailMessages.id, {
      onDelete: "set null",
    }),
    to: jsonb("to").$type<MailAddress[]>().notNull().default([]),
    cc: jsonb("cc").$type<MailAddress[]>().notNull().default([]),
    bcc: jsonb("bcc").$type<MailAddress[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    html: text("html").notNull().default(""),
    attachments: jsonb("attachments").$type<DraftAttachment[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // 메시지 삭제 시 ON DELETE SET NULL이 초안을 찾는 데 쓴다
  (t) => [index("mail_drafts_source_message_idx").on(t.sourceMessageId)],
);
