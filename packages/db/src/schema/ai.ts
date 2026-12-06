import { index, jsonb, numeric, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { connectedAccounts } from "./accounts.ts";

// AI 액션과 AI 금지 폴더 (SPEC 7.17, ADR 045). gateway 코어 테이블이다.

/**
 * AI 처리 금지 범위. 하위 폴더에 상속된다.
 * - `mail_folder`: `account_id` + 메일함 경로(`target`)
 * - `path`: 파일 볼륨 가상 경로(`/Docs/비밀`). 메모도 파일 볼륨의 .md라 이 종류로 막는다.
 */
export const aiPolicies = pgTable(
  "ai_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    accountId: uuid("account_id").references(() => connectedAccounts.id, { onDelete: "cascade" }),
    target: text("target").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("ai_policies_target").on(t.kind, t.accountId, t.target).nullsNotDistinct()],
);

/** AI 액션 결과 캐시. 키는 액션/옵션/모델/프롬프트 버전/입력 해시의 SHA-256 */
export const aiActionCache = pgTable(
  "ai_action_cache",
  {
    key: text("key").primaryKey(),
    actionId: text("action_id").notNull(),
    /** mail | note */
    resourceKind: text("resource_kind").notNull(),
    resourceId: text("resource_id").notNull(),
    modelRef: text("model_ref").notNull(),
    promptVersion: text("prompt_version").notNull(),
    result: jsonb("result").$type<unknown>().notNull(),
    /** 처음 만들 때 든 비용. 단가가 없으면 null */
    cost: numeric("cost", { precision: 14, scale: 6 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("ai_action_cache_resource_idx").on(t.resourceKind, t.resourceId),
    index("ai_action_cache_expires_idx").on(t.expiresAt),
  ],
);
