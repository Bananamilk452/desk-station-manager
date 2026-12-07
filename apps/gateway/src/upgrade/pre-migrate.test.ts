import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dumpName,
  pendingMigrations,
  preMigrateDump,
  pruneDumps,
  writeAppVersion,
} from "./pre-migrate.ts";

// 마이그레이션 전 DB 덤프 (T14.12) 🔒: 대기 중인 마이그레이션이 있으면 먼저 덤프, 실패하면 멈춘다

const journal = {
  entries: [
    { idx: 0, when: 100, tag: "0000_init" },
    { idx: 1, when: 200, tag: "0001_a" },
    { idx: 2, when: 300, tag: "0002_b" },
  ],
};

/** drizzle.__drizzle_migrations 흉내 */
function fakePool(applied: number[] | null) {
  return {
    query: (sql: string) => {
      if (sql.includes("to_regclass")) return Promise.resolve({ rows: [{ ok: applied !== null }] });
      const list = applied ?? [];
      return Promise.resolve({
        rows: [
          {
            created_at: list.length === 0 ? null : String(Math.max(...list)),
            n: String(list.length),
          },
        ],
      });
    },
  } as never;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "desk-pm-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pendingMigrations", () => {
  it("새 설치는 덤프하지 않는다", async () => {
    expect((await pendingMigrations(fakePool(null), journal)).fresh).toBe(true);
    expect((await pendingMigrations(fakePool([]), journal)).fresh).toBe(true);
  });
  it("마지막 적용 이후 항목이 대기 중", async () => {
    expect(await pendingMigrations(fakePool([100, 200]), journal)).toEqual({
      fresh: false,
      applied: 2,
      pending: ["0002_b"],
    });
    expect((await pendingMigrations(fakePool([100, 200, 300]), journal)).pending).toEqual([]);
  });
});

function base(runner: (f: string) => Promise<void>) {
  return {
    pool: fakePool([100, 200]),
    journal,
    databaseUrl: "postgres://desk:pw@postgres:5432/desk",
    dumpsDir: path.join(dir, "dumps"),
    configDir: dir,
    nextVersion: "0.15.0",
    keep: 2,
    runner: (f: string) => runner(f),
  };
}

describe("preMigrateDump", () => {
  it("이전 버전(app-version)과 다음 버전으로 이름을 짓는다", async () => {
    await writeAppVersion(dir, "0.14.0");
    const r = await preMigrateDump(base((f) => Promise.resolve(writeFileSync(f, "dump"))));
    expect(r.dumped).toBe("pre-migrate-0.14.0-0.15.0.dump");
    expect(existsSync(path.join(dir, "dumps", "pre-migrate-0.14.0-0.15.0.dump"))).toBe(true);
    // 같은 업그레이드를 다시 시도하면 덮어쓰지 않는다
    const again = await preMigrateDump(base((f) => Promise.resolve(writeFileSync(f, "dump2"))));
    expect(again.dumped).not.toBe(r.dumped);
  });

  it("덤프가 실패하면 예외를 던지고 반쯤 쓴 파일을 남기지 않는다", async () => {
    await expect(
      preMigrateDump(
        base((f) => {
          writeFileSync(f, "partial");
          return Promise.reject(new Error("pg_dump 실패"));
        }),
      ),
    ).rejects.toThrow("pg_dump 실패");
    expect(readdirSync(path.join(dir, "dumps"))).toEqual([]);
  });

  it("대기 중인 마이그레이션이 없으면 덤프하지 않는다", async () => {
    const r = await preMigrateDump({
      ...base(() => Promise.reject(new Error("불리면 안 된다"))),
      pool: fakePool([100, 200, 300]),
    });
    expect(r.dumped).toBeNull();
  });

  it("이름에 쓸 수 없는 문자는 바꾼다", () => {
    expect(dumpName("0.14.0/../x", "0.15.0 beta")).toBe("pre-migrate-0.14.0_.._x-0.15.0_beta.dump");
  });
});

describe("pruneDumps", () => {
  it("최근 n개만 남긴다", async () => {
    for (const [i, n] of ["a", "b", "c"].entries()) {
      const f = path.join(dir, `pre-migrate-${n}.dump`);
      writeFileSync(f, n);
      const t = new Date(Date.now() - (3 - i) * 60_000);
      utimesSync(f, t, t);
    }
    writeFileSync(path.join(dir, "other.dump"), "x");
    expect(await pruneDumps(dir, 2)).toEqual(["pre-migrate-a.dump"]);
    expect(readdirSync(dir).toSorted()).toEqual([
      "other.dump",
      "pre-migrate-b.dump",
      "pre-migrate-c.dump",
    ]);
  });
});
