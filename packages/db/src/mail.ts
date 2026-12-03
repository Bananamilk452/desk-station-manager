// 메일 모듈 전용 진입점 (ADR 023). modules/**는 `@desk/db`(루트)와 `@desk/db/schema`를 import할 수 없고,
// 자기 테이블과 쿼리 도구만 여기서 가져온다. DB 핸들은 ctx.db로 받는다.
export {
  mailDrafts,
  mailFolders,
  mailIdentities,
  mailMessages,
  type DraftAttachment,
  type MailAddress,
} from "./schema/mail.ts";
export type { ModuleDatabase } from "./module-db.ts";
export {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
