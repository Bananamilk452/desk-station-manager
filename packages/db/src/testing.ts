import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { createDb, runMigrations, type DbHandle } from "./index.ts";

/** DB 통합 테스트용 URL. 없으면 해당 테스트는 건너뛴다. */
export const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"];

export interface TestDatabase extends DbHandle {
  url: string;
  /** 연결을 닫고 데이터베이스를 지운다. */
  drop: () => Promise<void>;
}

/**
 * 테스트 파일마다 빈 데이터베이스를 만들고 마이그레이션을 적용한다.
 * `TEST_DATABASE_URL`의 사용자에게 CREATE DATABASE 권한이 있어야 한다.
 */
export async function createTestDatabase(baseUrl: string): Promise<TestDatabase> {
  const name = `desk_test_${randomBytes(6).toString("hex")}`;
  const admin = new Pool({ connectionString: baseUrl, max: 1 });
  await admin.query(`create database ${name}`);
  await admin.end();

  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const handle = createDb(url.toString(), { max: 4 });
  await runMigrations(handle.db);

  return {
    ...handle,
    url: url.toString(),
    drop: async () => {
      await handle.close();
      const cleanup = new Pool({ connectionString: baseUrl, max: 1 });
      await cleanup.query(`drop database if exists ${name} with (force)`);
      await cleanup.end();
    },
  };
}
