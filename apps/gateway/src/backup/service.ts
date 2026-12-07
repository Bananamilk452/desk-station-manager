import { randomBytes } from "node:crypto";
import { createReadStream, type ReadStream } from "node:fs";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { constants } from "node:fs";
import {
  DEFAULT_SOURCES,
  repoSchema,
  type BackupManifest,
  type BackupEvent,
  type RepoSpec,
  type SourceId,
} from "@desk/backup/contract";
import { and, desc, eq, inArray, schema, sql, type Database } from "@desk/db";
import { backupSettingsSchema, type BackupSettings } from "@desk/module-backup/manifest";
import {
  AppError,
  BACKUP_RUN_KINDS,
  BACKUP_RUN_STATUSES,
  BACKUP_RUN_TRIGGERS,
  BACKUP_TARGET_KINDS,
  ErrorCode,
  REPO_TEST_STATES,
  backupTargetConfigSchema,
  type BackupLsEntry,
  type BackupRun,
  type BackupSnapshot,
  type BackupStatus,
  type BackupTarget,
  type BackupTargetConfig,
  type MonitorOverview,
  type backupTargetInputSchema,
  type exportInputSchema,
  type partialRestoreInputSchema,
} from "@desk/shared";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import type { RequestInfo } from "../context.ts";
import type { AuditService } from "../core/audit.ts";
import type { MasterKeySource } from "../core/crypto/master-key.ts";
import type { SecretStore } from "../core/secrets.ts";
import type { JobRunner } from "../jobs/queue.ts";
import type { Logger } from "../logger.ts";
import type { NotificationService } from "../notifications/service.ts";
import { BackupServiceError, type BackupClient } from "./client.ts";
import { migrationLevel, type Journal } from "./manifest.ts";
import { mergeInto, safeJoin, uniqueName } from "./volumes.ts";

// 백업 코어 (SPEC 7.22, T14.3~T14.7, T14.9, ADR 054). backup 컨테이너에 일을 시키고 결과를 backup_runs에 남긴다.
// 🔒 저장소 자격증명과 백업 암호는 secrets(마스터 키 암호화)에만 있고 응답/로그/감사 로그에 넣지 않는다.

export const BACKUP_MODULE_ID = "backup";
export const BACKUP_TICK_JOB = "backup.tick";
export const BACKUP_CHECK_JOB = "backup.check";
export const BACKUP_SWEEP_JOB = "backup.sweep";
/** CLI(`pnpm cli backup`)가 넣는 수동 백업 요청 */
export const BACKUP_REQUEST_JOB = "backup.request";
export const PASSWORD_SECRET = "backup.password";
export const targetSecretKey = (id: string) => `backup.target.${id}`;

const targetSecretsSchema = z.object({
  secretAccessKey: z.string().optional(),
  privateKey: z.string().optional(),
  password: z.string().optional(),
});
type TargetSecrets = z.infer<typeof targetSecretsSchema>;

type RunKind = BackupRun["kind"];
type RunTrigger = BackupRun["trigger"];

const TAG_OF: Record<RunTrigger, string> = {
  schedule: "auto",
  manual: "manual",
  pre_restore: "pre-restore",
  pre_upgrade: "pre-upgrade",
  cli: "cli",
};

const pickEnum = <T extends string>(values: readonly T[], v: string | null, fallback: T): T =>
  values.find((x) => x === v) ?? fallback;

/** 빈 값은 빼고 자격증명만 남긴다 */
function nonEmptySecrets(s: Record<string, string | undefined>): TargetSecrets {
  const out: TargetSecrets = {};
  if (s["secretAccessKey"] !== undefined && s["secretAccessKey"] !== "")
    out.secretAccessKey = s["secretAccessKey"];
  if (s["privateKey"] !== undefined && s["privateKey"] !== "") out.privateKey = s["privateKey"];
  if (s["password"] !== undefined && s["password"] !== "") out.password = s["password"];
  return out;
}

/** 저장소 설정 + 자격증명 → backup 서비스 요청 형식 (계약 스키마로 검증) */
export function repoFromInput(cfg: BackupTargetConfig, s: TargetSecrets): RepoSpec {
  const raw =
    cfg.kind === "s3"
      ? { ...cfg, secretAccessKey: s.secretAccessKey ?? "" }
      : cfg.kind === "sftp"
        ? { ...cfg, privateKey: s.privateKey ?? "" }
        : cfg.kind === "rest"
          ? { ...cfg, password: s.password ?? "" }
          : cfg;
  const parsed = repoSchema.safeParse(raw);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new AppError(ErrorCode.ValidationFailed, `저장소 설정이 부족합니다: ${missing}`);
  }
  return parsed.data;
}

const sourcesFor = (s: BackupSettings): SourceId[] => [
  ...DEFAULT_SOURCES,
  ...(s.includeKdeconnect ? (["kdeconnect-state"] as const) : []),
];

const newJobId = () => `j${randomBytes(9).toString("base64url")}`;

function fmtBytes(n: number | null): string {
  if (n === null) return "";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export interface BackupConfig {
  /** gateway에서 본 staging 볼륨 (`/backup-staging`) */
  stagingDir: string;
  filesRoot: string;
  appVersion: string;
  journal: Journal;
  masterKey: { source: MasterKeySource; fingerprint: string };
  /** 에이전트 메모리(hindsight)가 켜져 있고 응답하는가 (memory 프로필) */
  hindsight: () => Promise<boolean>;
}

export interface MutationMeta {
  req: RequestInfo | null;
  sessionId: string | null;
}

type TargetRow = typeof schema.backupTargets.$inferSelect;
type RunRow = typeof schema.backupRuns.$inferSelect;

export interface BackupService {
  configured: boolean;
  settings: () => Promise<BackupSettings>;
  status: () => Promise<BackupStatus>;
  monitorSummary: () => Promise<MonitorOverview["backup"]>;
  listTargets: () => Promise<BackupTarget[]>;
  createTarget: (
    input: z.output<typeof backupTargetInputSchema>,
    m: MutationMeta,
  ) => Promise<BackupTarget>;
  updateTarget: (
    id: string,
    input: z.output<typeof backupTargetInputSchema>,
    m: MutationMeta,
  ) => Promise<BackupTarget>;
  deleteTarget: (id: string, m: MutationMeta) => Promise<void>;
  testTarget: (
    id: string,
  ) => Promise<{ state: BackupTarget["lastTestState"] & string; message: string }>;
  passwordSet: () => Promise<boolean>;
  setPassword: (password: string, m: MutationMeta) => Promise<void>;
  /** 백업 시작 (비동기). 저장소를 고르지 않으면 켜진 저장소 전부 차례로 */
  startBackup: (o: {
    trigger: RunTrigger;
    targetId?: string;
    requestId?: string;
  }) => Promise<string>;
  /** 백업을 끝까지 기다린다 (복원 전 자동 백업, CLI) */
  backupAndWait: (o: { trigger: RunTrigger; targetId: string }) => Promise<BackupRun>;
  runCheck: (targetId?: string) => Promise<void>;
  listRuns: (limit: number) => Promise<BackupRun[]>;
  getRun: (id: string) => Promise<BackupRun>;
  snapshots: (targetId: string) => Promise<BackupSnapshot[]>;
  ls: (
    targetId: string,
    snapshot: string,
    dir: string,
  ) => Promise<{ items: BackupLsEntry[]; truncated: boolean }>;
  partialRestore: (
    targetId: string,
    input: z.output<typeof partialRestoreInputSchema>,
    m: MutationMeta,
  ) => Promise<string>;
  exportArchive: (
    targetId: string,
    input: z.output<typeof exportInputSchema>,
    m: MutationMeta,
  ) => Promise<string>;
  download: (runId: string) => Promise<{ name: string; size: number; stream: () => ReadStream }>;
  /** 저장소 설정 + 자격증명 → backup 서비스 요청 형식 */
  repoOf: (targetId: string) => Promise<{ repo: RepoSpec; password: string; target: TargetRow }>;
  repoFromInput: (config: BackupTargetConfig, secrets: TargetSecrets) => RepoSpec;
  buildManifest: () => Promise<Omit<BackupManifest, "sources" | "dbs">>;
  syncSchedules: () => Promise<void>;
  sweep: () => Promise<void>;
  /**
   * 기동 때: 끝나지 않은 run을 실패로. 전체 복원 직후 첫 기동이면 진행 중이던 백업은 바로 그 스냅샷을 만든
   * 백업이다(DB 덤프가 그 도중에 떠졌다): 성공으로 표시한다
   */
  recover: (o?: { restored: boolean }) => Promise<void>;
  client: BackupClient | null;
}

export function createBackupService(deps: {
  db: Database;
  secrets: SecretStore;
  audit: AuditService;
  notifications: NotificationService;
  logger: Logger;
  jobs: JobRunner;
  client: BackupClient | null;
  config: BackupConfig;
  getSettings: () => Promise<Record<string, unknown>>;
  timezone: () => Promise<string>;
  publicOrigin: () => Promise<string | null>;
}): BackupService {
  const { db, logger, client, config } = deps;
  const progress = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve();

  const settings = async (): Promise<BackupSettings> =>
    backupSettingsSchema.parse(await deps.getSettings().catch(() => ({})));

  const need = (): BackupClient => {
    if (client === null)
      throw new AppError(
        ErrorCode.Unavailable,
        "backup 서비스가 구성되지 않았습니다 (compose backup)",
      );
    return client;
  };

  /** backup 서비스 오류 → 사용자 메시지 (자격증명은 서비스가 이미 가렸다) */
  const asAppError = (err: unknown): AppError => {
    if (err instanceof AppError) return err;
    if (err instanceof BackupServiceError) {
      if (err.code === "WRONG_PASSWORD") return new AppError(ErrorCode.Forbidden, err.message);
      if (err.code === "BUSY" || err.code === "LOCKED")
        return new AppError(ErrorCode.Conflict, err.message);
      if (err.code === "REPO_MISSING" || err.code === "NOT_FOUND")
        return new AppError(ErrorCode.NotFound, err.message);
      if (err.code === "BAD_REQUEST" || err.code === "BAD_ARCHIVE" || err.code === "BAD_SNAPSHOT")
        return new AppError(ErrorCode.ValidationFailed, err.message);
      if (err.status === 503) return new AppError(ErrorCode.Unavailable, err.message);
      return new AppError(ErrorCode.Unavailable, `백업 작업 실패: ${err.message}`);
    }
    logger.error({ err }, "backup operation failed");
    return new AppError(ErrorCode.Internal, "백업 작업 중 오류가 발생했습니다");
  };

  const getPassword = async (): Promise<string> => {
    const p = await deps.secrets.get(PASSWORD_SECRET);
    if (p === null) throw new AppError(ErrorCode.BadRequest, "백업 암호를 먼저 설정하세요");
    return p;
  };

  const readSecrets = async (id: string): Promise<TargetSecrets> => {
    const raw = await deps.secrets.get(targetSecretKey(id));
    if (raw === null) return {};
    const parsed = targetSecretsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  };

  const getTarget = async (id: string): Promise<TargetRow> => {
    const row = await db.query.backupTargets.findFirst({ where: eq(schema.backupTargets.id, id) });
    if (row === undefined) throw new AppError(ErrorCode.NotFound, "저장소를 찾을 수 없습니다");
    return row;
  };

  const toTarget = async (row: TargetRow): Promise<BackupTarget> => {
    const s = await readSecrets(row.id);
    const cfg = backupTargetConfigSchema.safeParse({ ...row.config, kind: row.kind });
    return {
      id: row.id,
      name: row.name,
      kind: pickEnum(BACKUP_TARGET_KINDS, row.kind, "local"),
      config: cfg.success ? cfg.data : { kind: "local", path: "?" },
      enabled: row.enabled,
      secrets: {
        secretAccessKey: (s.secretAccessKey ?? "") !== "",
        privateKey: (s.privateKey ?? "") !== "",
        password: (s.password ?? "") !== "",
      },
      initializedAt: row.initializedAt?.toISOString() ?? null,
      lastTestAt: row.lastTestAt?.toISOString() ?? null,
      lastTestState:
        row.lastTestState === null ? null : pickEnum(REPO_TEST_STATES, row.lastTestState, "error"),
      createdAt: row.createdAt.toISOString(),
    };
  };

  const repoOf = async (id: string) => {
    const target = await getTarget(id);
    const cfg = backupTargetConfigSchema.parse({ ...target.config, kind: target.kind });
    return {
      repo: repoFromInput(cfg, await readSecrets(id)),
      password: await getPassword(),
      target,
    };
  };

  const toRun = (r: RunRow, names: Map<string, string>): BackupRun => {
    const meta = r.meta ?? {};
    const dl = meta["download"];
    const download =
      r.status === "ok" &&
      typeof dl === "object" &&
      dl !== null &&
      "name" in dl &&
      "size" in dl &&
      typeof dl.name === "string" &&
      typeof dl.size === "number"
        ? { name: dl.name, size: dl.size }
        : null;
    return {
      id: r.id,
      targetId: r.targetId,
      targetName: r.targetId === null ? null : (names.get(r.targetId) ?? null),
      kind: pickEnum(BACKUP_RUN_KINDS, r.kind, "backup"),
      trigger: pickEnum(BACKUP_RUN_TRIGGERS, r.trigger, "manual"),
      status: pickEnum(BACKUP_RUN_STATUSES, r.status, "failed"),
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      snapshotId: r.snapshotId,
      bytesAdded: r.bytesAdded,
      totalBytes: r.totalBytes,
      files: r.files,
      message: r.message,
      progress: r.status === "running" ? (progress.get(r.id) ?? null) : null,
      download,
    };
  };

  const targetNames = async () =>
    new Map(
      (
        await db
          .select({ id: schema.backupTargets.id, name: schema.backupTargets.name })
          .from(schema.backupTargets)
      ).map((t) => [t.id, t.name]),
    );

  const newRun = async (o: {
    targetId: string | null;
    kind: RunKind;
    trigger: RunTrigger;
    meta?: Record<string, unknown>;
  }): Promise<string> => {
    const [row] = await db
      .insert(schema.backupRuns)
      .values({ targetId: o.targetId, kind: o.kind, trigger: o.trigger, meta: o.meta ?? {} })
      .returning({ id: schema.backupRuns.id });
    if (row === undefined) throw new Error("backup run insert failed");
    return row.id;
  };

  const finishRun = async (
    id: string,
    patch: Partial<
      Pick<RunRow, "snapshotId" | "bytesAdded" | "totalBytes" | "files" | "message">
    > & {
      status: "ok" | "failed";
      meta?: Record<string, unknown>;
    },
  ) => {
    progress.delete(id);
    const { meta, ...rest } = patch;
    await db
      .update(schema.backupRuns)
      .set({
        ...rest,
        finishedAt: new Date(),
        ...(meta === undefined
          ? {}
          : {
              meta: sql`coalesce(${schema.backupRuns.meta}, '{}'::jsonb) || ${JSON.stringify(meta)}::jsonb`,
            }),
      })
      .where(eq(schema.backupRuns.id, id));
  };

  const notifyFailure = async (title: string, body: string) => {
    await deps.notifications
      .notify({
        category: "backup.failed",
        title,
        body: body.slice(0, 500),
        severity: "error",
        tag: "backup.failed",
        link: "/app/backup?tab=runs",
      })
      .catch((err: unknown) => logger.warn({ err }, "backup failure notify failed"));
  };

  const buildManifest = async (): Promise<Omit<BackupManifest, "sources" | "dbs">> => ({
    format: 1,
    app: "desk-station",
    appVersion: config.appVersion,
    migration: migrationLevel(config.journal),
    createdAt: new Date().toISOString(),
    publicOrigin: await deps.publicOrigin(),
    masterKey: config.masterKey,
  });

  /** 한 번에 하나만 (backup 서비스도 겹치면 BUSY): 앞 작업이 끝난 뒤에 시작한다 */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn);
    chain = p.catch(() => undefined);
    return p;
  };

  const ensureInitialized = async (target: TargetRow, repo: RepoSpec, password: string) => {
    if (target.initializedAt !== null) return;
    const st = await need().status(repo, password);
    if (st.state === "missing") await need().init(repo, password);
    else if (st.state !== "ok") throw new AppError(ErrorCode.BadRequest, st.message);
    await db
      .update(schema.backupTargets)
      .set({ initializedAt: new Date(), lastTestState: "ok", lastTestAt: new Date() })
      .where(eq(schema.backupTargets.id, target.id));
  };

  const doBackup = async (runId: string, targetId: string, trigger: RunTrigger): Promise<void> => {
    const c = need();
    const s = await settings();
    try {
      const { repo, password, target } = await repoOf(targetId);
      await ensureInitialized(target, repo, password);
      let done: Extract<BackupEvent, { type: "done" }> | null = null;
      let failure: string | null = null;
      await c.backup(
        {
          repo,
          password,
          sources: sourcesFor(s),
          hindsight: s.includeHindsight && (await config.hindsight().catch(() => false)),
          tags: [TAG_OF[trigger]],
          manifest: await buildManifest(),
        },
        (e) => {
          if (e.type === "progress") progress.set(runId, e.percent);
          else if (e.type === "phase") progress.set(runId, 0);
          else if (e.type === "done") done = e;
          else if (e.type === "error") failure = e.message;
        },
      );
      const ok = done as Extract<BackupEvent, { type: "done" }> | null;
      if (ok === null)
        throw new BackupServiceError("FAILED", failure ?? "백업이 끝나지 않았습니다", 502);
      await finishRun(runId, {
        status: "ok",
        snapshotId: ok.snapshotId,
        bytesAdded: ok.dataAdded,
        totalBytes: ok.totalBytes,
        files: ok.totalFiles,
        message:
          ok.warnings.length === 0
            ? null
            : `경고 ${ok.warnings.length}건: ${ok.warnings.slice(0, 3).join(" / ")}`,
        meta: { dbs: ok.dbs, warnings: ok.warnings },
      });
      if (s.pruneAfterBackup && trigger !== "pre_restore") {
        const fid = await newRun({ targetId, kind: "forget", trigger });
        try {
          const r = await c.forget(repo, password, {
            daily: s.keepDaily,
            weekly: s.keepWeekly,
            monthly: s.keepMonthly,
          });
          await finishRun(fid, {
            status: "ok",
            message: `스냅샷 ${r.removed}개 정리, ${r.kept}개 보존`,
          });
        } catch (err) {
          const e = asAppError(err);
          await finishRun(fid, { status: "failed", message: e.message });
          await notifyFailure("백업 보존 정책 적용 실패", e.message);
        }
      }
    } catch (err) {
      const e = asAppError(err);
      await finishRun(runId, { status: "failed", message: e.message });
      await notifyFailure("백업 실패", e.message);
      logger.warn({ runId, err: e.message }, "backup failed");
      throw e;
    }
  };

  const enabledTargets = async () =>
    db
      .select()
      .from(schema.backupTargets)
      .where(eq(schema.backupTargets.enabled, true))
      .orderBy(schema.backupTargets.createdAt);

  const startBackup: BackupService["startBackup"] = async (o) => {
    need();
    await getPassword();
    const targets =
      o.targetId === undefined ? await enabledTargets() : [await getTarget(o.targetId)];
    if (targets.length === 0)
      throw new AppError(ErrorCode.BadRequest, "켜진 백업 저장소가 없습니다");
    const runIds: Array<{ id: string; target: string }> = [];
    for (const t of targets)
      runIds.push({
        id: await newRun({
          targetId: t.id,
          kind: "backup",
          trigger: o.trigger,
          ...(o.requestId === undefined ? {} : { meta: { requestId: o.requestId } }),
        }),
        target: t.id,
      });
    void serial(async () => {
      for (const r of runIds) await doBackup(r.id, r.target, o.trigger).catch(() => undefined);
    });
    return runIds[0]?.id ?? "";
  };

  const getRunRow = async (id: string): Promise<RunRow> => {
    const row = await db.query.backupRuns.findFirst({ where: eq(schema.backupRuns.id, id) });
    if (row === undefined) throw new AppError(ErrorCode.NotFound, "실행 기록을 찾을 수 없습니다");
    return row;
  };

  const getRun = async (id: string) => toRun(await getRunRow(id), await targetNames());

  const listRuns = async (limit: number) => {
    const rows = await db
      .select()
      .from(schema.backupRuns)
      .orderBy(desc(schema.backupRuns.startedAt))
      .limit(limit);
    const names = await targetNames();
    return rows.map((r) => toRun(r, names));
  };

  const stagingOf = (job: string, ...rest: string[]) =>
    safeJoin(config.stagingDir, path.join(job, ...rest));

  const dateIn = async (d: Date) => {
    const tz = await deps.timezone();
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  };

  const runCheck: BackupService["runCheck"] = async (targetId) => {
    const s = await settings();
    const targets = targetId === undefined ? await enabledTargets() : [await getTarget(targetId)];
    for (const t of targets) {
      if (t.initializedAt === null) continue;
      const rid = await newRun({
        targetId: t.id,
        kind: "check",
        trigger: targetId === undefined ? "schedule" : "manual",
      });
      await serial(async () => {
        try {
          const { repo, password } = await repoOf(t.id);
          const r = await need().check(repo, password, s.checkReadDataPercent);
          await finishRun(rid, { status: r.ok ? "ok" : "failed", message: r.message });
          if (!r.ok) await notifyFailure(`저장소 검사 실패: ${t.name}`, r.message);
        } catch (err) {
          const e = asAppError(err);
          await finishRun(rid, { status: "failed", message: e.message });
          await notifyFailure(`저장소 검사 실패: ${t.name}`, e.message);
        }
      });
    }
  };

  const lastBackups = async () => {
    const [last] = await db
      .select()
      .from(schema.backupRuns)
      .where(eq(schema.backupRuns.kind, "backup"))
      .orderBy(desc(schema.backupRuns.startedAt))
      .limit(1);
    const [lastOk] = await db
      .select()
      .from(schema.backupRuns)
      .where(and(eq(schema.backupRuns.kind, "backup"), eq(schema.backupRuns.status, "ok")))
      .orderBy(desc(schema.backupRuns.startedAt))
      .limit(1);
    const [running] = await db
      .select()
      .from(schema.backupRuns)
      .where(eq(schema.backupRuns.status, "running"))
      .orderBy(desc(schema.backupRuns.startedAt))
      .limit(1);
    return { last, lastOk, running };
  };

  const nextRunAt = async (s: BackupSettings): Promise<string | null> => {
    if (!s.scheduleEnabled) return null;
    try {
      return (
        CronExpressionParser.parse(s.schedule, { tz: await deps.timezone() })
          .next()
          .toISOString() ?? null
      );
    } catch {
      return null;
    }
  };

  return {
    configured: client !== null,
    client,
    settings,
    repoOf,
    repoFromInput,
    buildManifest,

    status: async () => {
      const s = await settings();
      const [targets, pw, health, lb] = await Promise.all([
        db.select({ id: schema.backupTargets.id }).from(schema.backupTargets),
        deps.secrets.get(PASSWORD_SECRET),
        client === null ? Promise.resolve(null) : client.health(),
        lastBackups(),
      ]);
      const names = await targetNames();
      return {
        configured: targets.length > 0 && pw !== null,
        passwordSet: pw !== null,
        serviceAvailable: health?.ok === true,
        serviceMessage:
          client === null
            ? "backup 서비스가 구성되지 않았습니다"
            : health === null
              ? "backup 서비스가 응답하지 않습니다"
              : null,
        running: lb.running === undefined ? null : toRun(lb.running, names),
        lastBackup: lb.last === undefined ? null : toRun(lb.last, names),
        lastSuccessAt: lb.lastOk?.finishedAt?.toISOString() ?? null,
        nextRunAt: await nextRunAt(s),
        masterKeyInBackup:
          config.masterKey.source === "config-file" || config.masterKey.source === "generated",
        sources: sourcesFor(s),
      };
    },

    monitorSummary: async () => {
      const [targets, pw, lb] = await Promise.all([
        db.select({ id: schema.backupTargets.id }).from(schema.backupTargets),
        deps.secrets.get(PASSWORD_SECRET),
        lastBackups(),
      ]);
      const configured = targets.length > 0 && pw !== null;
      if (!configured)
        return {
          configured: false,
          status: "none",
          lastRunAt: null,
          message: "백업 저장소와 암호를 설정하세요 (백업 앱)",
        };
      if (lb.running?.kind === "backup")
        return {
          configured,
          status: "running",
          lastRunAt: lb.running.startedAt.toISOString(),
          message: `백업 중${progress.get(lb.running.id) === undefined ? "" : ` ${progress.get(lb.running.id)}%`}`,
        };
      if (lb.last === undefined)
        return { configured, status: "none", lastRunAt: null, message: "아직 백업하지 않았습니다" };
      if (lb.last.status === "failed")
        return {
          configured,
          status: "failed",
          lastRunAt: (lb.last.finishedAt ?? lb.last.startedAt).toISOString(),
          message: `${lb.last.message ?? "실패"}${
            lb.lastOk === undefined
              ? ""
              : ` · 마지막 성공 ${lb.lastOk.startedAt.toISOString().slice(0, 10)}`
          }`,
        };
      return {
        configured,
        status: "ok",
        lastRunAt: (lb.last.finishedAt ?? lb.last.startedAt).toISOString(),
        message:
          `스냅샷 ${lb.last.snapshotId?.slice(0, 8) ?? ""} · ${fmtBytes(lb.last.totalBytes)}`.trim(),
      };
    },

    listTargets: async () => {
      const rows = await db
        .select()
        .from(schema.backupTargets)
        .orderBy(schema.backupTargets.createdAt);
      return Promise.all(rows.map(toTarget));
    },

    createTarget: async (input, m) => {
      const count = await db.$count(schema.backupTargets);
      if (count >= 10)
        throw new AppError(ErrorCode.Conflict, "저장소는 10개까지 등록할 수 있습니다");
      const { kind, ...cfg } = input.config;
      const secrets = nonEmptySecrets(input.secrets);
      // 필요한 자격증명이 있는지 미리 확인한다
      repoFromInput(input.config, secrets);
      const [row] = await db
        .insert(schema.backupTargets)
        .values({ name: input.name, kind, config: cfg, enabled: input.enabled })
        .returning();
      if (row === undefined) throw new Error("backup target insert failed");
      await deps.secrets.set(targetSecretKey(row.id), JSON.stringify(secrets));
      await deps.audit.record({
        action: "backup.target_create",
        target: row.id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { name: row.name, kind },
      });
      return toTarget(row);
    },

    updateTarget: async (id, input, m) => {
      const row = await getTarget(id);
      if (row.kind !== input.config.kind)
        throw new AppError(
          ErrorCode.ValidationFailed,
          "저장소 종류는 바꿀 수 없습니다 (새로 등록하세요)",
        );
      const prev = await readSecrets(id);
      const next: TargetSecrets = { ...prev, ...nonEmptySecrets(input.secrets) };
      repoFromInput(input.config, next);
      const { kind: _kind, ...cfg } = input.config;
      const locationChanged = JSON.stringify(cfg) !== JSON.stringify(row.config);
      const [updated] = await db
        .update(schema.backupTargets)
        .set({
          name: input.name,
          config: cfg,
          enabled: input.enabled,
          updatedAt: new Date(),
          // 위치가 바뀌면 다시 확인/초기화한다
          ...(locationChanged
            ? { initializedAt: null, lastTestState: null, lastTestAt: null }
            : {}),
        })
        .where(eq(schema.backupTargets.id, id))
        .returning();
      if (updated === undefined)
        throw new AppError(ErrorCode.NotFound, "저장소를 찾을 수 없습니다");
      await deps.secrets.set(targetSecretKey(id), JSON.stringify(next));
      await deps.audit.record({
        action: "backup.target_update",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: {
          name: input.name,
          locationChanged,
          credentialsChanged: Object.values(input.secrets).some(
            (v) => typeof v === "string" && v !== "",
          ),
        },
      });
      return toTarget(updated);
    },

    deleteTarget: async (id, m) => {
      const row = await getTarget(id);
      await db.delete(schema.backupTargets).where(eq(schema.backupTargets.id, id));
      await deps.secrets.delete(targetSecretKey(id));
      await deps.audit.record({
        action: "backup.target_delete",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { name: row.name, kind: row.kind },
      });
    },

    testTarget: async (id) => {
      try {
        const { repo, password, target } = await repoOf(id);
        const r = await need().status(repo, password);
        await db
          .update(schema.backupTargets)
          .set({
            lastTestAt: new Date(),
            lastTestState: r.state,
            ...(r.state === "ok" && target.initializedAt === null
              ? { initializedAt: new Date() }
              : {}),
          })
          .where(eq(schema.backupTargets.id, id));
        return r;
      } catch (err) {
        throw asAppError(err);
      }
    },

    passwordSet: async () => (await deps.secrets.get(PASSWORD_SECRET)) !== null,

    setPassword: async (password, m) => {
      const old = await deps.secrets.get(PASSWORD_SECRET);
      if (old === password) return;
      // 이미 만든 저장소는 restic 키도 바꾼다. 하나라도 실패하면 앞에서 바꾼 것을 되돌린다
      const changed: RepoSpec[] = [];
      if (old !== null) {
        const inited = await db
          .select()
          .from(schema.backupTargets)
          .where(sql`${schema.backupTargets.initializedAt} is not null`);
        try {
          await serial(async () => {
            for (const t of inited) {
              const cfg = backupTargetConfigSchema.parse({ ...t.config, kind: t.kind });
              const repo = repoFromInput(cfg, await readSecrets(t.id));
              await need().keyPasswd(repo, old, password);
              changed.push(repo);
            }
          });
        } catch (err) {
          for (const repo of changed)
            await need()
              .keyPasswd(repo, password, old)
              .catch(() => undefined);
          throw asAppError(err);
        }
      }
      await deps.secrets.set(PASSWORD_SECRET, password);
      await deps.audit.record({
        action: "backup.password",
        req: m.req,
        sessionId: m.sessionId,
        meta: { changed: old !== null, repositories: changed.length },
      });
    },

    startBackup,

    backupAndWait: async (o) => {
      const id = await startBackup(o);
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        const run = await getRunRow(id);
        if (run.status !== "running") return toRun(run, await targetNames());
      }
    },

    runCheck,
    listRuns,
    getRun,

    snapshots: async (targetId) => {
      try {
        const { repo, password } = await repoOf(targetId);
        const r = await need().snapshots(repo, password);
        return r.items.map((s) => ({
          id: s.id,
          time: s.time,
          tags: s.tags,
          totalBytes: s.totalBytes,
          totalFiles: s.totalFiles,
        }));
      } catch (err) {
        throw asAppError(err);
      }
    },

    ls: async (targetId, snapshot, dir) => {
      try {
        const { repo, password } = await repoOf(targetId);
        return await need().ls(repo, password, { snapshot, source: "files", path: dir });
      } catch (err) {
        throw asAppError(err);
      }
    },

    partialRestore: async (targetId, input, m) => {
      const { repo, password, target } = await repoOf(targetId);
      const runId = await newRun({
        targetId,
        kind: "restore",
        trigger: "manual",
        meta: { snapshot: input.snapshot, paths: input.paths.slice(0, 20), mode: input.mode },
      });
      await deps.audit.record({
        action: "backup.restore",
        target: targetId,
        req: m.req,
        sessionId: m.sessionId,
        meta: {
          snapshot: input.snapshot,
          paths: input.paths.slice(0, 20),
          count: input.paths.length,
          mode: input.mode,
        },
      });
      const job = newJobId();
      void serial(async () => {
        try {
          const r = await need().restore(repo, password, {
            snapshot: input.snapshot,
            source: "files",
            paths: input.paths,
            jobId: job,
          });
          const out = stagingOf(job, "out");
          let destRel = "/";
          if (input.mode === "restored") destRel = `/Restored/${await dateIn(new Date())}`;
          const dest = safeJoin(config.filesRoot, destRel);
          const res = await mergeInto(out, dest);
          await finishRun(runId, {
            status: "ok",
            files: res.files,
            totalBytes: res.bytes,
            message: `${destRel === "/" ? "원래 위치" : destRel}에 ${res.files}개 파일을 꺼냈습니다${
              res.renamed > 0 ? ` (이름이 겹친 ${res.renamed}개는 번호를 붙임)` : ""
            }`,
            meta: { dest: destRel, roots: res.roots.slice(0, 50), restored: r.files },
          });
        } catch (err) {
          const e = asAppError(err);
          await finishRun(runId, { status: "failed", message: e.message });
          await notifyFailure(`복원 실패: ${target.name}`, e.message);
        } finally {
          await rm(path.join(config.stagingDir, job), { recursive: true, force: true }).catch(
            () => undefined,
          );
        }
      });
      return runId;
    },

    exportArchive: async (targetId, input, m) => {
      const { repo, password, target } = await repoOf(targetId);
      const job = newJobId();
      const runId = await newRun({
        targetId,
        kind: "export",
        trigger: "manual",
        meta: { snapshot: input.snapshot, job, destination: input.destination },
      });
      await deps.audit.record({
        action: "backup.export",
        target: targetId,
        req: m.req,
        sessionId: m.sessionId,
        meta: { snapshot: input.snapshot, destination: input.destination, folder: input.folder },
      });
      void serial(async () => {
        try {
          const r = await need().exportArchive(repo, password, {
            snapshot: input.snapshot,
            jobId: job,
          });
          if (input.destination === "files") {
            const folder = safeJoin(config.filesRoot, input.folder);
            await mkdir(folder, { recursive: true });
            const name = await uniqueName(folder, r.file);
            await copyFile(
              stagingOf(job, r.file),
              path.join(folder, name),
              constants.COPYFILE_EXCL,
            );
            await rm(path.join(config.stagingDir, job), { recursive: true, force: true });
            await finishRun(runId, {
              status: "ok",
              totalBytes: r.size,
              message: `${path.posix.join(input.folder, name)}에 저장했습니다`,
            });
          } else {
            await finishRun(runId, {
              status: "ok",
              totalBytes: r.size,
              message: "내려받을 수 있습니다",
              meta: { download: { name: r.file, size: r.size } },
            });
          }
        } catch (err) {
          const e = asAppError(err);
          await finishRun(runId, { status: "failed", message: e.message });
          await notifyFailure(`아카이브 내보내기 실패: ${target.name}`, e.message);
          await rm(path.join(config.stagingDir, job), { recursive: true, force: true }).catch(
            () => undefined,
          );
        }
      });
      return runId;
    },

    download: async (runId) => {
      const run = await getRunRow(runId);
      const meta = run.meta ?? {};
      const job = typeof meta["job"] === "string" ? meta["job"] : null;
      const dl = toRun(run, new Map()).download;
      if (run.kind !== "export" || job === null || dl === null)
        throw new AppError(ErrorCode.NotFound, "내려받을 아카이브가 없습니다");
      const file = stagingOf(job, path.basename(dl.name));
      const st = await stat(file).catch(() => null);
      if (st === null)
        throw new AppError(ErrorCode.NotFound, "아카이브가 정리되었습니다. 다시 내보내세요");
      return { name: dl.name, size: st.size, stream: () => createReadStream(file) };
    },

    syncSchedules: async () => {
      const s = await settings();
      const tz = await deps.timezone();
      if (client === null) return;
      const valid = (c: string) => {
        try {
          CronExpressionParser.parse(c, { tz });
          return true;
        } catch {
          return false;
        }
      };
      if (s.scheduleEnabled && valid(s.schedule))
        await deps.jobs.schedule(BACKUP_TICK_JOB, s.schedule, {}, { tz });
      else await deps.jobs.unschedule(BACKUP_TICK_JOB, "").catch(() => undefined);
      if (valid(s.checkSchedule))
        await deps.jobs.schedule(BACKUP_CHECK_JOB, s.checkSchedule, {}, { tz });
      await deps.jobs.schedule(BACKUP_SWEEP_JOB, "47 * * * *");
    },

    sweep: async () => {
      const s = await settings();
      const cutoff = Date.now() - s.exportRetentionHours * 3_600_000;
      const entries = await readdir(config.stagingDir, { withFileTypes: true }).catch(() => []);
      // 진행 중인 내보내기/복원의 작업 폴더는 남긴다
      const running = await db
        .select({ meta: schema.backupRuns.meta })
        .from(schema.backupRuns)
        .where(
          and(
            eq(schema.backupRuns.status, "running"),
            inArray(schema.backupRuns.kind, ["export", "restore", "full_restore"]),
          ),
        );
      const keep = new Set(
        running
          .map((r) => (typeof r.meta?.["job"] === "string" ? r.meta["job"] : ""))
          .filter(Boolean),
      );
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".") || keep.has(e.name)) continue;
        const st = await stat(path.join(config.stagingDir, e.name)).catch(() => null);
        if (st !== null && st.mtimeMs < cutoff)
          await rm(path.join(config.stagingDir, e.name), { recursive: true, force: true }).catch(
            () => undefined,
          );
      }
    },

    recover: async (o) => {
      if (o?.restored === true)
        await db
          .update(schema.backupRuns)
          .set({ status: "ok", finishedAt: new Date(), message: "이 백업에서 복원했습니다" })
          .where(
            and(eq(schema.backupRuns.status, "running"), eq(schema.backupRuns.kind, "backup")),
          );
      await db
        .update(schema.backupRuns)
        .set({
          status: "failed",
          finishedAt: new Date(),
          message: "gateway가 다시 시작되어 중단되었습니다",
        })
        .where(eq(schema.backupRuns.status, "running"));
    },
  };
}
