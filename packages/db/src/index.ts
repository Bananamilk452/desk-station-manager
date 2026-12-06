import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import type { ModuleDatabase } from "./module-db.ts";
import * as schema from "./schema/index.ts";

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema> & { $client: Pool };

export const MIGRATIONS_DIR = fileURLToPath(new URL("../drizzle", import.meta.url));

export interface DbHandle {
  pool: Pool;
  db: Database;
  close: () => Promise<void>;
}

/** 같은 연결 풀을 쓰는 스키마 없는 핸들 (모듈 SDK v4 `ctx.db`) */
export function moduleDb(db: Database): ModuleDatabase {
  return drizzle(db.$client);
}

export type { ModuleDatabase };

export function createDb(connectionString: string, options: { max?: number } = {}): DbHandle {
  const pool = new Pool({ connectionString, max: options.max ?? 10 });
  const db = drizzle(pool, { schema });
  return { pool, db, close: () => pool.end() };
}

/** 기동 시 호출한다. 적용되지 않은 마이그레이션을 순서대로 실행한다. */
export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
}

export async function pingDb(pool: Pool): Promise<boolean> {
  try {
    await pool.query("select 1");
    return true;
  } catch {
    return false;
  }
}

export { schema };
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
  like,
  lt,
  lte,
  ne,
  or,
  sql,
  sum,
} from "drizzle-orm";
