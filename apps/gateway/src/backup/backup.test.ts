import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMaintenanceService } from "./maintenance.ts";
import {
  checkCompat,
  checkMasterKey,
  masterKeyFingerprint,
  migrationLevel,
  readJournal,
} from "./manifest.ts";
import { mergeInto, replaceContents, safeJoin, uniqueName } from "./volumes.ts";

// 백업/복원 단위 테스트 (T14.7, T14.8, T14.10) 🔒

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "desk-bk-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function m(source: "env" | "docker-secret" | "config-file" | "generated", fingerprint: string) {
  return { masterKey: { source, fingerprint } };
}

function svc() {
  return createMaintenanceService({
    configDir: dir,
    stopBackground: () => Promise.resolve(),
    resumeBackground: () => Promise.resolve(),
  });
}

describe("마스터 키 호환성", () => {
  const k1 = masterKeyFingerprint(new Uint8Array(32).fill(1));
  const k2 = masterKeyFingerprint(new Uint8Array(32).fill(2));

  it("지문은 키를 드러내지 않고 같은 키면 같다", () => {
    expect(k1).toMatch(/^[0-9a-f]{32}$/);
    expect(k1).toBe(masterKeyFingerprint(new Uint8Array(32).fill(1)));
    expect(k1).not.toBe(k2);
  });

  it("지금 서버가 파일 키면 백업의 config/master.key를 쓴다", () => {
    expect(
      checkMasterKey(m("config-file", k1), { source: "generated", fingerprint: k2 }),
    ).toMatchObject({
      ok: true,
      fromArchive: true,
    });
  });

  it("지금 서버가 환경변수 키면 백업의 키와 같아야 한다", () => {
    expect(checkMasterKey(m("config-file", k1), { source: "env", fingerprint: k1 })).toMatchObject({
      ok: true,
      fromArchive: false,
    });
    expect(checkMasterKey(m("config-file", k1), { source: "env", fingerprint: k2 }).ok).toBe(false);
    expect(
      checkMasterKey(m("generated", k1), { source: "docker-secret", fingerprint: k2 }).ok,
    ).toBe(false);
  });

  it("백업한 서버가 환경변수 키를 썼으면 같은 키를 환경변수로 줘야만 복원한다", () => {
    expect(checkMasterKey(m("env", k1), { source: "config-file", fingerprint: k2 }).ok).toBe(false);
    expect(checkMasterKey(m("env", k1), { source: "config-file", fingerprint: k1 }).ok).toBe(false);
    expect(checkMasterKey(m("env", k1), { source: "env", fingerprint: k1 }).ok).toBe(true);
  });
});

describe("버전 호환성 (실제 저널)", () => {
  const journal = readJournal();
  const level = migrationLevel(journal);
  it("이 버전의 마이그레이션 수준", () => {
    expect(level.count).toBe(journal.entries.length);
    expect(level.last).toBe(journal.entries.at(-1)?.tag);
  });
  it("한 단계 이전 백업은 복원 뒤 마이그레이션, 다음 단계 백업은 거부", () => {
    const prev = journal.entries.at(-2);
    expect(
      checkCompat(
        { appVersion: "0.13.0", migration: { count: level.count - 1, last: prev?.tag ?? null } },
        { appVersion: "0.14.0", journal },
      ),
    ).toMatchObject({ ok: true, willMigrate: true });
    expect(
      checkCompat(
        { appVersion: "0.15.0", migration: { count: level.count + 1, last: "9999_future" } },
        { appVersion: "0.14.0", journal },
      ).ok,
    ).toBe(false);
  });
});

describe("복원 파일 반영", () => {
  it("safeJoin: 밖으로 나가는 경로 거부", () => {
    expect(safeJoin(dir, "/a/b")).toBe(path.join(dir, "a", "b"));
    expect(() => safeJoin(dir, "/a/../../etc")).toThrow(/.+/);
    expect(() => safeJoin(dir, "a\0b")).toThrow(/.+/);
  });

  it("uniqueName: 겹치면 번호를 붙인다", async () => {
    writeFileSync(path.join(dir, "a.txt"), "x");
    writeFileSync(path.join(dir, "a (2).txt"), "x");
    expect(await uniqueName(dir, "a.txt")).toBe("a (3).txt");
    expect(await uniqueName(dir, "b.txt")).toBe("b.txt");
  });

  it("mergeInto: 덮어쓰지 않고 합치며 링크는 건너뛴다", async () => {
    const src = path.join(dir, "src");
    const dest = path.join(dir, "dest");
    mkdirSync(path.join(src, "Docs"), { recursive: true });
    mkdirSync(path.join(dest, "Docs"), { recursive: true });
    writeFileSync(path.join(src, "Docs", "a.md"), "old version");
    writeFileSync(path.join(src, "Docs", "b.md"), "b");
    writeFileSync(path.join(dest, "Docs", "a.md"), "current");
    if (process.platform !== "win32") symlinkSync("/etc/passwd", path.join(src, "Docs", "link"));
    const r = await mergeInto(src, dest);
    expect(r).toMatchObject({ files: 2, renamed: 1, roots: ["Docs"] });
    expect(readFileSync(path.join(dest, "Docs", "a.md"), "utf8")).toBe("current");
    expect(readFileSync(path.join(dest, "Docs", "a (2).md"), "utf8")).toBe("old version");
    expect(existsSync(path.join(dest, "Docs", "link"))).toBe(false);
  });

  it("replaceContents: 루트는 두고 내용만 바꾼다", async () => {
    const dest = path.join(dir, "vol");
    const src = path.join(dir, "snap");
    mkdirSync(path.join(dest, "newer"), { recursive: true });
    writeFileSync(path.join(dest, "newer", "x"), "x");
    mkdirSync(path.join(src, "keep"), { recursive: true });
    writeFileSync(path.join(src, "keep", "y"), "y");
    await replaceContents(dest, src);
    expect(readdirSync(dest)).toEqual(["keep"]);
    expect(readFileSync(path.join(dest, "keep", "y"), "utf8")).toBe("y");
    await replaceContents(dest, null);
    expect(readdirSync(dest)).toEqual([]);
  });
});

describe("유지보수 모드", () => {
  it("복원 중 죽으면 다음 기동 때 '중단됨'으로 잠근다", async () => {
    const a = svc();
    expect(a.state()).toBeNull();
    await a.enter();
    expect(a.state()?.reason).toBe("restore");
    const b = svc();
    expect(b.state()?.reason).toBe("restore_interrupted");
    expect(b.progress().phase).toBe("failed");
  });

  it("데이터를 바꾸기 전 실패는 풀고, 끝나면 안내를 남긴다 (재인덱싱 한 번)", async () => {
    const a = svc();
    await a.enter();
    await a.leave();
    expect(svc().state()).toBeNull();
    await a.enter();
    a.complete({ at: "2026-12-08T00:00:00Z", fromVersion: "0.13.0", originChanged: true });
    const b = svc();
    expect(b.state()).toBeNull();
    expect(b.notice()).toMatchObject({ fromVersion: "0.13.0", originChanged: true });
    expect(b.takeReindex()).toBe(true);
    expect(svc().takeReindex()).toBe(false);
  });
});
