import type { NodePgDatabase } from "drizzle-orm/node-postgres";

/**
 * 모듈에 주는 DB 핸들 (모듈 SDK v4, ADR 023). 관계형 쿼리(`db.query.*`)용 스키마 타입은 붙이지 않는다.
 * 모듈은 `@desk/db/<moduleId>`의 자기 테이블에만 select/insert/update/delete 빌더로 접근한다.
 */
export type ModuleDatabase = NodePgDatabase;
