import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, pingDb, runMigrations, type DbHandle } from "./index.ts";

// 실제 Postgres가 있을 때만 실행한다 (CI는 postgres 서비스 컨테이너, 로컬은 수동).
const url = process.env["TEST_DATABASE_URL"];

describe.skipIf(url === undefined)("postgres migrations", () => {
  let handle: DbHandle;

  beforeAll(() => {
    handle = createDb(url ?? "", { max: 2 });
  });

  afterAll(async () => {
    await handle.close();
  });

  it("DB에 연결된다", async () => {
    expect(await pingDb(handle.pool)).toBe(true);
  });

  it("마이그레이션은 여러 번 실행해도 안전하다", async () => {
    await runMigrations(handle.db);
    await expect(runMigrations(handle.db)).resolves.toBeUndefined();
  });
});
