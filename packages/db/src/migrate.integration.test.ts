import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pingDb, runMigrations, schema } from "./index.ts";
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from "./testing.ts";

// 실제 Postgres가 있을 때만 실행한다 (CI는 postgres 서비스 컨테이너, 로컬은 수동).
describe.skipIf(TEST_DATABASE_URL === undefined)("postgres migrations", () => {
  let handle: TestDatabase;

  beforeAll(async () => {
    handle = await createTestDatabase(TEST_DATABASE_URL ?? "");
  });

  afterAll(async () => {
    await handle.drop();
  });

  it("DB에 연결된다", async () => {
    expect(await pingDb(handle.pool)).toBe(true);
  });

  it("마이그레이션은 여러 번 실행해도 안전하다", async () => {
    await runMigrations(handle.db);
    await expect(runMigrations(handle.db)).resolves.toBeUndefined();
  });

  it("1단계 테이블이 모두 있다", async () => {
    const res = await handle.pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const tables = res.rows.map((r) => r.table_name);
    for (const t of [
      "owner",
      "credentials",
      "sessions",
      "recovery_codes",
      "settings",
      "secrets",
      "audit_log",
      "notifications",
      "push_subscriptions",
      "notification_prefs",
    ]) {
      expect(tables).toContain(t);
    }
  });

  it("owner는 한 행만 허용한다", async () => {
    await handle.db.insert(schema.owner).values({ id: 1, webauthnUserId: "u" });
    await expect(
      handle.db.insert(schema.owner).values({ id: 2, webauthnUserId: "u2" }),
    ).rejects.toThrow(/owner_single_row|Failed query/);
  });
});
