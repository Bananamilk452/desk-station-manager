import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// SPEC 5.4. 단일 사용자 전용이므로 사용자 ID 컬럼은 두지 않는다.

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** 설치 정보와 소유자 프로필. 항상 id=1 한 행만 있다. */
export const owner = pgTable(
  "owner",
  {
    id: integer("id").primaryKey().default(1),
    displayName: text("display_name").notNull().default("owner"),
    locale: text("locale").notNull().default("ko"),
    timezone: text("timezone").notNull().default("Asia/Seoul"),
    publicOrigin: text("public_origin"),
    /** `passkey_or_password` | `password_and_passkey` */
    loginPolicy: text("login_policy").notNull().default("passkey_or_password"),
    /** WebAuthn user handle (base64url). 패스키 등록 시 고정 값으로 쓴다. */
    webauthnUserId: text("webauthn_user_id").notNull(),
    setupCompletedAt: timestamp("setup_completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [check("owner_single_row", sql`${t.id} = 1`)],
);

/** 패스워드 해시(1개)와 패스키(여러 개) */
export const credentials = pgTable(
  "credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** `password` | `passkey` */
    type: text("type").notNull(),
    name: text("name"),
    passwordHash: text("password_hash"),
    /** base64url credential ID */
    credentialId: text("credential_id").unique(),
    /** base64url COSE 공개 키 */
    publicKey: text("public_key"),
    counter: bigint("counter", { mode: "number" }).notNull().default(0),
    transports: jsonb("transports").$type<string[]>(),
    deviceType: text("device_type"),
    backedUp: boolean("backed_up"),
    rpId: text("rp_id"),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [index("credentials_type_idx").on(t.type)],
);

/** 서버 측 세션. id는 쿠키 토큰의 HMAC이고 토큰 원문은 저장하지 않는다. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    reauthAt: timestamp("reauth_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    /** `password` | `passkey` | `recovery` | `setup` */
    method: text("method").notNull(),
  },
  (t) => [index("sessions_expires_idx").on(t.expiresAt)],
);

export const recoveryCodes = pgTable("recovery_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  codeHash: text("code_hash").notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** 모듈 설정. system 범위는 device_id = '' */
export const settings = pgTable(
  "settings",
  {
    scope: text("scope").notNull(),
    deviceId: text("device_id").notNull().default(""),
    moduleId: text("module_id").notNull(),
    value: jsonb("value").$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.deviceId, t.moduleId] })],
);

/** 마스터 키로 암호화한 시크릿. key는 `core.session_key`, `settings:<module>:<field>` 형식 */
export const secrets = pgTable("secrets", {
  key: text("key").primaryKey(),
  ciphertext: text("ciphertext").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    action: text("action").notNull(),
    success: boolean("success").notNull().default(true),
    target: text("target"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    sessionId: text("session_id"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
  },
  (t) => [index("audit_log_at_idx").on(t.at), index("audit_log_action_idx").on(t.action)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    category: text("category").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"),
    actions: jsonb("actions").$type<Array<{ id: string; title: string }>>(),
    /** `info` | `success` | `warning` | `error` */
    severity: text("severity").notNull().default("info"),
    tag: text("tag"),
    /** 같은 tag로 묶인 횟수 */
    count: integer("count").notNull().default(1),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("notifications_created_idx").on(t.createdAt),
    index("notifications_tag_idx").on(t.tag),
  ],
);

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  deviceLabel: text("device_label"),
  userAgent: text("user_agent"),
  sessionId: text("session_id"),
  createdAt: createdAt(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
});

/** 모듈 전용 키-값 저장소 (ADR 012). 모듈은 ModuleContext.kv로만 접근한다. */
export const moduleKv = pgTable(
  "module_kv",
  {
    moduleId: text("module_id").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").$type<unknown>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.moduleId, t.key] })],
);

/**
 * 연결된 계정 (SPEC 7.3, T3.1, ADR 017). 토큰/패스워드는 여기 두지 않고 `secrets`에
 * `accounts.token:<id>`, `accounts.cred:<id>`로 암호화해 둔다.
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
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("connected_accounts_kind_idx").on(t.kind)],
);

/** DAV 전용 앱 비밀번호 (T3.12). 원문은 저장하지 않고 HMAC만 둔다. */
export const davAppPasswords = pgTable("dav_app_passwords", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  hash: text("hash").notNull().unique(),
  createdAt: createdAt(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export const notificationPrefs = pgTable("notification_prefs", {
  category: text("category").primaryKey(),
  enabled: boolean("enabled").notNull(),
  /** `auto` | `toast` | `push` | `both` */
  channel: text("channel").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
