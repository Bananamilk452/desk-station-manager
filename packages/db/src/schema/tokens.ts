import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

// API 토큰 (SPEC 7.15.2, ADR 053). iOS 단축어의 `/api/capture`만 부를 수 있다. gateway 코어 테이블이다.

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** 토큰 원문의 SHA-256 hex. 원문은 저장하지 않는다 (발급 때 한 번만 보여 준다) */
    tokenHash: text("token_hash").notNull().unique(),
    /** 구별용 앞부분 (`dsk_cap_` + 4자) */
    prefix: text("prefix").notNull(),
    /** 범위는 `capture` 하나로 고정한다 (SPEC 7.15.2) */
    scope: text("scope").notNull().default("capture"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastUsedIp: text("last_used_ip"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    check("api_tokens_scope_check", sql`${t.scope} = 'capture'`),
    index("api_tokens_created_idx").on(t.createdAt),
  ],
);
