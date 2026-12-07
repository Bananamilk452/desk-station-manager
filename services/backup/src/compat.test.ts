import { describe, expect, it } from "vitest";
import { checkCompat, compareSemver } from "./compat.ts";
import { quoteIdent, restorePrelude, parsePgUrl } from "./pg.ts";

// 복원 호환성 (T14.10) 🔒와 DB 복원 준비 SQL

const tags = ["0000_init", "0001_a", "0002_b"];

describe("checkCompat", () => {
  it("같은 버전은 그대로, 이전 버전은 복원 뒤 마이그레이션", () => {
    expect(
      checkCompat(
        { appVersion: "0.14.0", migration: { count: 3, last: "0002_b" } },
        { appVersion: "0.14.0", tags },
      ),
    ).toMatchObject({
      ok: true,
      willMigrate: false,
    });
    expect(
      checkCompat(
        { appVersion: "0.13.0", migration: { count: 2, last: "0001_a" } },
        { appVersion: "0.14.0", tags },
      ),
    ).toMatchObject({
      ok: true,
      willMigrate: true,
    });
  });
  it("새 버전 백업은 거부 (마이그레이션 수 또는 앱 버전)", () => {
    expect(
      checkCompat(
        { appVersion: "0.15.0", migration: { count: 4, last: "0003_c" } },
        { appVersion: "0.14.0", tags },
      ).ok,
    ).toBe(false);
    expect(
      checkCompat(
        { appVersion: "0.14.1", migration: { count: 3, last: "0002_b" } },
        { appVersion: "0.14.0", tags },
      ).ok,
    ).toBe(false);
  });
  it("마이그레이션 기록이 갈라졌으면 거부", () => {
    expect(
      checkCompat(
        { appVersion: "0.13.0", migration: { count: 2, last: "0001_other" } },
        { appVersion: "0.14.0", tags },
      ).ok,
    ).toBe(false);
  });
  it("semver 비교", () => {
    expect(compareSemver("0.14.0", "0.14.0")).toBe(0);
    expect(compareSemver("v0.15.0", "0.14.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0-rc.2", "1.0.0-rc.10")).toBeLessThan(0);
    expect(compareSemver("x", "1.0.0")).toBeNull();
  });
});

describe("DB 복원 준비", () => {
  it("시스템 스키마는 두고 사용자 스키마를 지운 뒤 public을 만든다", () => {
    const sql = restorePrelude([
      "public",
      "drizzle",
      "pgboss",
      "pg_catalog",
      "pg_toast",
      "information_schema",
      'we"ird',
    ]);
    expect(sql).toContain('DROP SCHEMA IF EXISTS "public" CASCADE;');
    expect(sql).toContain('DROP SCHEMA IF EXISTS "pgboss" CASCADE;');
    expect(sql).toContain('DROP SCHEMA IF EXISTS "we""ird" CASCADE;');
    expect(sql).not.toContain("pg_catalog");
    expect(sql).not.toContain("information_schema");
    expect(sql).toContain("CREATE SCHEMA IF NOT EXISTS public;");
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });
  it("접속 URL 해석 (비밀번호 디코딩)", () => {
    expect(parsePgUrl("postgres://desk:p%40ss@postgres:5432/desk")).toEqual({
      host: "postgres",
      port: "5432",
      user: "desk",
      password: "p@ss",
      database: "desk",
    });
    expect(() => parsePgUrl("mysql://x")).toThrow(/.+/);
  });
});
