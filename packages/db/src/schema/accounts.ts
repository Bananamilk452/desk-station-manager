import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * 연결된 계정 (SPEC 7.3, T3.1, ADR 017). 토큰/패스워드는 여기 두지 않고 `secrets`에
 * `accounts.token:<id>`, `accounts.cred:<id>`로 암호화해 둔다.
 * 메일 테이블이 FK로 참조하므로 순환 import를 피하려고 파일을 나눴다.
 */
export const connectedAccounts = pgTable(
  "connected_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** `google` | `microsoft` | `imap` | `dav` | `mailgun` */
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    identity: text("identity"),
    /** 이 계정이 제공하는 기능 (`mail`, `send`, `calendar`, `contacts`) */
    services: jsonb("services").$type<string[]>().notNull().default([]),
    /** OAuth로 허용받은 scope */
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    /** 종류별 공개 설정 (호스트, 포트, URL 등). 시크릿 없음 */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** `ok` | `reauth` | `error` */
    status: text("status").notNull().default("ok"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("connected_accounts_kind_idx").on(t.kind)],
);
