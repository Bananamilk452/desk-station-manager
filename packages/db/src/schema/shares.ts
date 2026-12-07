import {
  bigserial,
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// 공유 링크 (SPEC 7.19, ADR 048). gateway 코어 테이블이다.

export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 토큰(32바이트 무작위)의 SHA-256 hex. 토큰 원문은 저장하지 않는다 */
    tokenHash: text("token_hash").notNull().unique(),
    /** 파일 볼륨 가상 경로 (만들 때 검증한 값) */
    path: text("path").notNull(),
    /** file | dir */
    kind: text("kind").notNull(),
    note: text("note"),
    /** argon2id. 없으면 비밀번호 없음 */
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** 없으면 무제한 */
    maxDownloads: integer("max_downloads"),
    downloadCount: integer("download_count").notNull().default(0),
    /** 다운로드 때 share.accessed 알림 */
    notify: boolean("notify").notNull().default(false),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastAccessAt: timestamp("last_access_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("share_links_path_idx").on(t.path),
    index("share_links_expires_idx").on(t.expiresAt),
  ],
);

export const shareAccessLog = pgTable(
  "share_access_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => shareLinks.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    /** view | download | password_failed | denied */
    result: text("result").notNull(),
    /** 받은 파일 (폴더 링크 안의 상대 경로, ZIP이면 "*.zip") */
    detail: text("detail"),
  },
  (t) => [
    index("share_access_log_link_idx").on(t.linkId, t.at.desc()),
    index("share_access_log_at_idx").on(t.at),
  ],
);
