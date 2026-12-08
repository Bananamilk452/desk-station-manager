import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BackupManifest, RepoSpec } from "@desk/backup/contract";
import { eq, schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { serverModule as backupModule } from "@desk/module-backup/server";
import type { BackupRun, BackupStatus, BackupTarget } from "@desk/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupServiceError, type BackupClient } from "../backup/client.ts";
import { migrationLevel, readJournal } from "../backup/manifest.ts";
import { INSTALLATION_SECRETS } from "../backup/restore.ts";
import { PASSWORD_SECRET, targetSecretKey } from "../backup/service.ts";
import { APP_VERSION } from "../version.ts";
import {
  completeSetup,
  createHarness,
  ORIGIN,
  type Client,
  type Harness,
} from "../test/harness.ts";

// 14단계 통합 테스트: 백업 저장소/암호/실행/복원/내보내기, 유지보수 모드, 마법사 복원 (T14.3~T14.10) 🔒

const SECRET = "s3-secret-key-do-not-leak";
const PW = "backup password long enough";

interface Calls {
  backup: Array<{ repo: RepoSpec; password: string; tags: string[] }>;
  keyPasswd: Array<{ old: string; next: string }>;
  dbRestore: string[];
  status: number;
}

function fakeClient(o: {
  staging: string;
  manifest: () => BackupManifest;
  failBackup?: () => boolean;
  dbGate?: Promise<void>;
}) {
  const calls: Calls = { backup: [], keyPasswd: [], dbRestore: [], status: 0 };
  const client: BackupClient = {
    health: () => Promise.resolve({ ok: true, restic: "restic 0.20.0", pgDump: "pg_dump 18" }),
    status: (_repo, password) => {
      calls.status++;
      return Promise.resolve(
        password === PW || password.startsWith("new ")
          ? { state: "missing", message: "새 저장소" }
          : { state: "wrong_password", message: "암호" },
      );
    },
    init: () => Promise.resolve(),
    backup: (req, onEvent) => {
      calls.backup.push({
        repo: req.repo as RepoSpec,
        password: req.password,
        tags: req.tags ?? [],
      });
      if (o.failBackup?.() === true) {
        onEvent({ type: "error", message: "S3 연결 실패" });
        return Promise.resolve();
      }
      onEvent({
        type: "progress",
        percent: 50,
        bytesDone: 1,
        totalBytes: 2,
        filesDone: 1,
        totalFiles: 2,
      });
      onEvent({
        type: "done",
        snapshotId: "a".repeat(64),
        dataAdded: 1234,
        totalBytes: 4096,
        totalFiles: 3,
        dbs: { desk: true, hindsight: false },
        warnings: [],
      });
      return Promise.resolve();
    },
    snapshots: () =>
      Promise.resolve({
        items: [
          {
            id: "a".repeat(64),
            time: "2026-12-08T03:30:00Z",
            tags: ["desk", "auto"],
            paths: [],
            totalBytes: 4096,
            totalFiles: 3,
          },
        ],
      }),
    ls: () =>
      Promise.resolve({
        items: [{ name: "Docs", type: "dir", path: "/Docs", size: null, mtime: null }],
        truncated: false,
      }),
    restore: (_r, _p, q) => {
      const out = path.join(o.staging, q.jobId, "out", "Docs");
      mkdirSync(out, { recursive: true });
      writeFileSync(path.join(out, "plan.md"), "# 옛 계획");
      return Promise.resolve({ dir: `${q.jobId}/out`, files: 1, bytes: 12 });
    },
    restoreFull: (_r, _p, q) => {
      const full = path.join(o.staging, q.jobId, "full");
      mkdirSync(path.join(full, "backup-src", "files", "Docs"), { recursive: true });
      writeFileSync(path.join(full, "backup-src", "files", "Docs", "restored.md"), "복원된 파일");
      mkdirSync(path.join(full, "backup-src", "mail"), { recursive: true });
      writeFileSync(path.join(full, "backup-src", "mail", "m.eml"), "mail");
      return Promise.resolve({ dir: `${q.jobId}/full`, manifest: o.manifest() });
    },
    forget: () => Promise.resolve({ removed: 1, kept: 4 }),
    check: () => Promise.resolve({ ok: true, message: "ok" }),
    keyPasswd: (_repo, old, next) => {
      calls.keyPasswd.push({ old, next });
      return Promise.resolve();
    },
    exportArchive: (_r, _p, q) => {
      mkdirSync(path.join(o.staging, q.jobId), { recursive: true });
      writeFileSync(
        path.join(o.staging, q.jobId, "desk-backup-2026-12-08-aaaaaaaa.tar"),
        "TARDATA",
      );
      return Promise.resolve({ file: "desk-backup-2026-12-08-aaaaaaaa.tar", size: 7 });
    },
    archiveInspect: () =>
      Promise.resolve({
        manifest: {
          ...o.manifest(),
          archive: {
            snapshotId: "b".repeat(64),
            snapshotTime: "2026-12-08T03:30:00Z",
            exportedAt: "2026-12-08T04:00:00Z",
          },
        },
        size: 7,
      }),
    archiveOpen: (_job, password) =>
      password === PW
        ? Promise.resolve({
            items: [
              {
                id: "b".repeat(64),
                time: "2026-12-08T03:30:00Z",
                tags: ["desk"],
                paths: [],
                totalBytes: 1,
                totalFiles: 1,
              },
            ],
          })
        : Promise.reject(
            new BackupServiceError("WRONG_PASSWORD", "백업 암호가 맞지 않습니다", 403),
          ),
    dbRestore: async (_job, db) => {
      calls.dbRestore.push(db);
      await o.dbGate;
    },
    stagingDelete: () => Promise.resolve(),
  };
  return { client, calls };
}

const s3Input = (name = "B2") => ({
  name,
  enabled: true,
  config: {
    kind: "s3" as const,
    endpoint: "https://s3.example.com",
    bucket: "desk-backup",
    prefix: "desk",
    region: "",
    pathStyle: true,
    accessKeyId: "AKIA_TEST",
  },
  secrets: { secretAccessKey: SECRET },
});

const noop = (): void => undefined;

const waitFor = async (fn: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timeout");
};

describe.skipIf(TEST_DATABASE_URL === undefined)("backup", () => {
  let h: Harness;
  let client: Client;
  let root: string;
  let fake: ReturnType<typeof fakeClient>;
  let manifest: BackupManifest;
  let failBackup = false;
  let exited = 0;
  let release: () => void = noop;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "desk-bkvol-"));
    const journal = readJournal();
    manifest = {
      format: 1,
      app: "desk-station",
      appVersion: APP_VERSION,
      migration: migrationLevel(journal),
      createdAt: "2026-12-08T03:30:00Z",
      publicOrigin: "https://old.example.com",
      masterKey: { source: "config-file", fingerprint: "0".repeat(32) },
      sources: ["files", "mail"],
      dbs: { desk: true, hindsight: false },
    };
    failBackup = false;
    exited = 0;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const staging = path.join(root, "staging-placeholder");
    fake = fakeClient({
      staging,
      manifest: () => manifest,
      failBackup: () => failBackup,
      dbGate: gate,
    });
    const volumes = { files: path.join(root, "files"), mail: path.join(root, "mail") };
    mkdirSync(volumes.files, { recursive: true });
    mkdirSync(volumes.mail, { recursive: true });
    h = await createHarness({
      modules: [backupModule],
      backupClient: fake.client,
      backupVolumes: volumes,
      onExit: () => exited++,
    });
    // 가짜 클라이언트가 실제 staging 폴더에 쓰게 한다
    const realStaging = h.core.config.backup?.stagingDir ?? "";
    fake = fakeClient({
      staging: realStaging,
      manifest: () => manifest,
      failBackup: () => failBackup,
      dbGate: gate,
    });
    Object.assign(h.core.backup.client ?? {}, fake.client);
  });
  afterEach(async () => {
    release();
    await h.close();
    rmSync(root, { recursive: true, force: true });
  });

  const setupDone = async () => {
    ({ client } = await completeSetup(h));
  };

  it("🔒 저장소 등록/변경/삭제는 재인증, 자격증명은 응답/감사 로그에 없다", async () => {
    await setupDone();
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    expect((await client.json("POST", "/api/backup/targets", s3Input())).status).toBe(403);
    await h.core.db.update(schema.sessions).set({ reauthAt: new Date() });
    const created = await client.json<BackupTarget>("POST", "/api/backup/targets", s3Input());
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain(SECRET);
    expect(created.body.secrets.secretAccessKey).toBe(true);
    const list = await client.json<{ items: BackupTarget[] }>("GET", "/api/backup/targets");
    expect(JSON.stringify(list.body)).not.toContain(SECRET);
    // 자격증명은 secrets 테이블에 암호화되어 있다 (평문 없음)
    const row = await h.core.db.query.secrets.findFirst({
      where: eq(schema.secrets.key, targetSecretKey(created.body.id)),
    });
    expect(row?.ciphertext).not.toContain(SECRET);
    expect(await h.core.secrets.get(targetSecretKey(created.body.id))).toContain(SECRET);
    // 수정 때 비우면 그대로 둔다
    const upd = await client.json<BackupTarget>("PUT", `/api/backup/targets/${created.body.id}`, {
      ...s3Input("B2 수정"),
      secrets: {},
    });
    expect(upd.status).toBe(200);
    expect(await h.core.secrets.get(targetSecretKey(created.body.id))).toContain(SECRET);
    // 종류는 바꿀 수 없다
    const bad = await client.json("PUT", `/api/backup/targets/${created.body.id}`, {
      name: "x",
      config: { kind: "local", path: "desk" },
    });
    expect(bad.status).toBe(400);
    const audit = await h.core.db.select().from(schema.auditLog);
    expect(JSON.stringify(audit)).not.toContain(SECRET);
    expect(audit.some((a) => a.action === "backup.target_create")).toBe(true);
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    expect((await client.json("DELETE", `/api/backup/targets/${created.body.id}`)).status).toBe(
      403,
    );
  });

  it("🔒 백업 암호: 재인증 + 따로 보관 확인, 바꾸면 만든 저장소의 키도 바꾼다", async () => {
    await setupDone();
    expect((await client.json("PUT", "/api/backup/password", { password: PW })).status).toBe(400);
    expect(
      (await client.json("PUT", "/api/backup/password", { password: "short", confirmStored: true }))
        .status,
    ).toBe(400);
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    expect(
      (await client.json("PUT", "/api/backup/password", { password: PW, confirmStored: true }))
        .status,
    ).toBe(403);
    await h.core.db.update(schema.sessions).set({ reauthAt: new Date() });
    expect(
      (await client.json("PUT", "/api/backup/password", { password: PW, confirmStored: true }))
        .status,
    ).toBe(200);
    expect(await h.core.secrets.get(PASSWORD_SECRET)).toBe(PW);
    const t = await client.json<BackupTarget>("POST", "/api/backup/targets", s3Input());
    await h.core.db
      .update(schema.backupTargets)
      .set({ initializedAt: new Date() })
      .where(eq(schema.backupTargets.id, t.body.id));
    const next = "new backup password 2026";
    expect(
      (await client.json("PUT", "/api/backup/password", { password: next, confirmStored: true }))
        .status,
    ).toBe(200);
    expect(fake.calls.keyPasswd).toEqual([{ old: PW, next }]);
    const audit = await h.core.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "backup.password"));
    expect(JSON.stringify(audit)).not.toContain(PW);
  });

  it("지금 백업: 기록, 보존 정리, 상태/모니터, 실패하면 backup.failed 알림", async () => {
    await setupDone();
    await client.json("PUT", "/api/backup/password", { password: PW, confirmStored: true });
    const t = await client.json<BackupTarget>("POST", "/api/backup/targets", s3Input());
    const run = await client.json<{ runId: string }>("POST", "/api/backup/run", {});
    expect(run.status).toBe(200);
    await waitFor(async () => (await h.core.backup.getRun(run.body.runId)).status !== "running");
    const r = await client.json<BackupRun>("GET", `/api/backup/runs/${run.body.runId}`);
    expect(r.body).toMatchObject({
      status: "ok",
      snapshotId: "a".repeat(64),
      totalBytes: 4096,
      trigger: "manual",
    });
    expect(fake.calls.backup[0]?.tags).toEqual(["manual"]);
    expect(fake.calls.backup[0]?.password).toBe(PW);
    await waitFor(async () =>
      (await h.core.backup.listRuns(10)).some((x) => x.kind === "forget" && x.status === "ok"),
    );
    const st = await client.json<BackupStatus>("GET", "/api/backup/status");
    expect(st.body).toMatchObject({ configured: true, passwordSet: true, serviceAvailable: true });
    expect((await h.core.monitor.overview()).backup).toMatchObject({
      configured: true,
      status: "ok",
    });
    expect(JSON.stringify(st.body)).not.toContain(SECRET);
    // 대상 저장소는 처음 백업 때 초기화된다
    const tg = await h.core.db.query.backupTargets.findFirst({
      where: eq(schema.backupTargets.id, t.body.id),
    });
    expect(tg?.initializedAt).not.toBeNull();

    failBackup = true;
    const r2 = await client.json<{ runId: string }>("POST", "/api/backup/run", {});
    await waitFor(async () => (await h.core.backup.getRun(r2.body.runId)).status !== "running");
    expect((await h.core.backup.getRun(r2.body.runId)).status).toBe("failed");
    const notes = await h.core.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.category, "backup.failed"));
    expect(notes.length).toBe(1);
    expect((await h.core.monitor.overview()).backup.status).toBe("failed");
  });

  it("일부 복원은 /Restored/<날짜>/로, 덮어쓰지 않는다. 내보낸 아카이브를 내려받는다", async () => {
    await setupDone();
    await client.json("PUT", "/api/backup/password", { password: PW, confirmStored: true });
    const t = await client.json<BackupTarget>("POST", "/api/backup/targets", s3Input());
    const files = path.join(h.core.config.dataDir, "files");
    mkdirSync(path.join(files, "Docs"), { recursive: true });
    writeFileSync(path.join(files, "Docs", "plan.md"), "# 지금 계획");

    const orig = await client.json<{ runId: string }>(
      "POST",
      `/api/backup/targets/${t.body.id}/restore`,
      {
        snapshot: "a".repeat(64),
        paths: ["/Docs/plan.md"],
        mode: "original",
      },
    );
    await waitFor(async () => (await h.core.backup.getRun(orig.body.runId)).status !== "running");
    expect(readFileSync(path.join(files, "Docs", "plan.md"), "utf8")).toBe("# 지금 계획");
    expect(readFileSync(path.join(files, "Docs", "plan (2).md"), "utf8")).toBe("# 옛 계획");

    const res = await client.json<{ runId: string }>(
      "POST",
      `/api/backup/targets/${t.body.id}/restore`,
      {
        snapshot: "a".repeat(64),
        paths: ["/Docs/plan.md"],
      },
    );
    await waitFor(async () => (await h.core.backup.getRun(res.body.runId)).status !== "running");
    const run = await h.core.backup.getRun(res.body.runId);
    expect(run.status).toBe("ok");
    const date = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    expect(readFileSync(path.join(files, "Restored", date, "Docs", "plan.md"), "utf8")).toBe(
      "# 옛 계획",
    );
    // 경로 검증
    expect(
      (
        await client.json("POST", `/api/backup/targets/${t.body.id}/restore`, {
          snapshot: "a".repeat(64),
          paths: ["../etc"],
        })
      ).status,
    ).toBe(400);

    const ex = await client.json<{ runId: string }>(
      "POST",
      `/api/backup/targets/${t.body.id}/export`,
      {
        snapshot: "a".repeat(64),
      },
    );
    await waitFor(async () => (await h.core.backup.getRun(ex.body.runId)).status !== "running");
    const dl = await client.req("GET", `/api/backup/runs/${ex.body.runId}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-disposition")).toMatch(/attachment; filename="desk-backup-/);
    expect(await dl.text()).toBe("TARDATA");
    expect((await client.json("GET", `/api/backup/runs/${res.body.runId}/download`)).status).toBe(
      404,
    );
  });

  it("🔒 전체 복원: 복원 전 백업 → 유지보수 모드(API 503) → 볼륨 교체, 설치별 토큰 유지, 안내 후 재시작", async () => {
    await setupDone();
    await client.json("PUT", "/api/backup/password", { password: PW, confirmStored: true });
    const t = await client.json<BackupTarget>("POST", "/api/backup/targets", s3Input());
    // 지금 서버의 설치별 토큰
    await h.core.secrets.set("docs.runner_token", "current-docrunner-token-value-0123456789");
    // 마스터 키가 다른 백업은 거부 (지금 서버는 환경변수 키)
    const bad = await client.json("POST", `/api/backup/targets/${t.body.id}/full-restore`, {
      snapshot: "a".repeat(64),
      confirm: "복원",
    });
    expect(bad.status).toBe(200);
    await waitFor(() => Promise.resolve(h.core.maintenance.progress().phase === "failed"));
    expect(h.core.maintenance.progress().error).toMatch(/MASTER_KEY/);
    expect(h.core.maintenance.state()).toBeNull();
    expect(fake.calls.dbRestore).toEqual([]);
    // 복원 전 자동 백업은 했다
    expect(fake.calls.backup.at(-1)?.tags).toEqual(["pre-restore"]);

    // 같은 키로 만든 백업
    manifest = {
      ...manifest,
      masterKey: {
        source: "env",
        fingerprint: (await h.core.backup.buildManifest()).masterKey.fingerprint,
      },
    };
    writeFileSync(path.join(root, "files", "newer.md"), "복원하면 사라진다");
    expect(
      (
        await client.json("POST", `/api/backup/targets/${t.body.id}/full-restore`, {
          snapshot: "a".repeat(64),
        })
      ).status,
    ).toBe(400);
    const ok = await client.json("POST", `/api/backup/targets/${t.body.id}/full-restore`, {
      snapshot: "a".repeat(64),
      confirm: "복원",
    });
    expect(ok.status).toBe(200);
    await waitFor(() => Promise.resolve(fake.calls.dbRestore.length === 1));
    // 유지보수 중: API/DAV는 503, 상태 확인은 열린다
    expect(h.core.maintenance.state()?.reason).toBe("restore");
    const blocked = await client.json<{ error: { code: string } }>("GET", "/api/backup/status");
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe("MAINTENANCE");
    const st = await client.json<{ maintenance: { reason: string } | null }>(
      "GET",
      "/api/system/status",
    );
    expect(st.body.maintenance?.reason).toBe("restore");
    release();
    await waitFor(() => Promise.resolve(exited === 1), 8000);
    expect(readFileSync(path.join(root, "files", "Docs", "restored.md"), "utf8")).toBe(
      "복원된 파일",
    );
    expect(existsSync(path.join(root, "files", "newer.md"))).toBe(false);
    expect(readFileSync(path.join(root, "mail", "m.eml"), "utf8")).toBe("mail");
    // 설치별 토큰은 지금 값 그대로 (복원된 DB에 다시 넣었다)
    expect(INSTALLATION_SECRETS).toContain("docs.runner_token");
    expect(await h.core.secrets.get("docs.runner_token")).toBe(
      "current-docrunner-token-value-0123456789",
    );
    const audit = await h.core.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "backup.full_restore"));
    expect(audit.length).toBe(1);
    expect(h.core.maintenance.notice()).toBeNull();
    expect(existsSync(path.join(h.core.config.configDir, "restore-notice.json"))).toBe(true);
    expect(existsSync(path.join(h.core.config.configDir, "maintenance.json"))).toBe(false);
  });

  it("🔒 마법사 복원: 설정 토큰 세션만, 새 버전 백업 거부, 틀린 암호 거부, 설치 후에는 410", async () => {
    const anon = h.client();
    const up = (c: Client) =>
      h.app.request(`${ORIGIN}/api/setup/restore/upload`, {
        method: "POST",
        headers: {
          host: "localhost:8080",
          origin: ORIGIN,
          "x-forwarded-for": "127.0.0.1",
          "content-type": "application/x-tar",
          cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        },
        body: "TARDATA",
      });
    expect((await up(anon)).status).toBe(401);
    await anon.json("POST", "/api/setup/token", { token: h.setupToken });
    manifest = { ...manifest, appVersion: "99.0.0", migration: { count: 999, last: "9999_x" } };
    const newer = await up(anon);
    expect(newer.status).toBe(200);
    const s1 = (await newer.json()) as { compat: { ok: boolean }; jobId: string };
    expect(s1.compat.ok).toBe(false);
    manifest = { ...manifest, appVersion: APP_VERSION, migration: migrationLevel(readJournal()) };
    const good = (await (await up(anon)).json()) as {
      compat: { ok: boolean };
      jobId: string;
      originChanged: boolean;
      masterKey: { ok: boolean };
    };
    expect(good.compat.ok).toBe(true);
    expect(good.originChanged).toBe(true);
    // 지금 서버는 환경변수 키라 지문이 다르면 막힌다
    expect(good.masterKey.ok).toBe(false);
    const wrong = await anon.json("POST", "/api/setup/restore/archive/start", {
      jobId: good.jobId,
      password: "wrong password",
    });
    expect(wrong.status).toBe(403);

    await completeSetup(h, anon);
    expect(
      (
        await anon.json("POST", "/api/setup/restore/archive/start", {
          jobId: good.jobId,
          password: PW,
        })
      ).status,
    ).toBe(410);
    expect((await up(anon)).status).toBe(410);
  });
});
