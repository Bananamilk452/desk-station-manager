import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  SNAPSHOT_SRC_ROOT,
  type BackupManifest,
  type RepoSpec,
  type SourceId,
} from "@desk/backup/contract";
import { schema, sql, type Database } from "@desk/db";
import { AppError, ErrorCode, type ArchiveSummary } from "@desk/shared";
import type { AuditService } from "../core/audit.ts";
import { parseMasterKey, type MasterKeySource } from "../core/crypto/master-key.ts";
import { createSecretBox } from "../core/crypto/secretbox.ts";
import type { SecretStore } from "../core/secrets.ts";
import type { Logger } from "../logger.ts";
import { BackupServiceError, type BackupClient } from "./client.ts";
import type { MaintenanceService } from "./maintenance.ts";
import { checkCompat, checkMasterKey, type Journal } from "./manifest.ts";
import type { BackupService, MutationMeta } from "./service.ts";
import { replaceContents, safeJoin } from "./volumes.ts";

// 전체 복원 (T14.8, T14.10, ADR 054) 🔒
// 1. 스냅샷을 staging에 모두 꺼낸다(서비스는 계속 돈다) → 2. 버전/마스터 키 호환성 확인 → 3. 유지보수 모드
// → 4. DB를 한 트랜잭션으로 복원 → 5. gateway가 마운트한 볼륨 내용을 바꾼다 → 6. 설치별 내부 토큰은 지금 값을 유지
// → 7. 안내 파일을 남기고 프로세스를 끝낸다(compose restart가 다시 띄우고, 이전 버전 백업이면 마이그레이션이 앞으로 돈다).

/**
 * 설치마다 따로인 내부 토큰/키. 사이드카(docrunner, terminal, kdeconnect, hindsight, meilisearch, backup)는
 * 시작할 때 읽은 값을 계속 쓰므로 복원 뒤에도 지금 값을 유지한다.
 */
export const INSTALLATION_SECRETS = [
  "docs.runner_token",
  "terminal.token",
  "kdeconnect.token",
  "agent.memory.llm_token",
  "agent.memory.api_key",
  "search.meili_master_key",
  "backup.token",
] as const;

export interface RestoreConfig {
  configDir: string;
  stagingDir: string;
  /** gateway가 마운트한 볼륨 (없으면 CLI로만 복원) */
  volumes: Partial<Record<SourceId, string>>;
  masterKey: { key: Uint8Array; source: MasterKeySource; fingerprint: string };
  appVersion: string;
  journal: Journal;
  hindsight: boolean;
}

export interface Prepared {
  jobId: string;
  manifest: BackupManifest;
}

export interface RestoreService {
  /** 스냅샷을 staging에 꺼내고 호환성을 확인한다 */
  prepare: (repo: RepoSpec, password: string, snapshot: string) => Promise<Prepared>;
  /** 아카이브/스냅샷 매니페스트 요약 + 호환성 */
  summarize: (
    manifest: BackupManifest,
    extra: {
      jobId: string;
      size: number | null;
      snapshotTime: string | null;
      currentOrigin: string | null;
    },
  ) => ArchiveSummary;
  /** 복원 실행 (비동기). 끝나면 프로세스를 다시 시작한다 */
  apply: (p: Prepared, o: MutationMeta & { originChanged: boolean }) => void;
  /** 지금 서버에서 저장소 스냅샷으로 전체 복원 (복원 전 자동 백업 포함) */
  fromTarget: (targetId: string, snapshot: string, m: MutationMeta) => Promise<void>;
  running: () => boolean;
}

export function createRestoreService(deps: {
  db: Database;
  secrets: SecretStore;
  audit: AuditService;
  logger: Logger;
  client: BackupClient | null;
  backup: BackupService;
  maintenance: MaintenanceService;
  config: RestoreConfig;
  publicOrigin: () => Promise<string | null>;
  /** 복원 뒤 프로세스 종료 (compose가 다시 띄운다). 테스트에서 바꾼다 */
  exit: () => void;
  /** DB 복원 뒤 파일을 쓰는 백그라운드 작업을 멈춘다 (되돌리지 않는다: 곧 다시 시작한다) */
  haltWrites: () => Promise<void>;
}): RestoreService {
  const { config, maintenance, logger } = deps;
  let busy = false;

  const need = (): BackupClient => {
    if (deps.client === null)
      throw new AppError(ErrorCode.Unavailable, "backup 서비스가 구성되지 않았습니다");
    return deps.client;
  };

  const toApp = (err: unknown): AppError => {
    if (err instanceof AppError) return err;
    if (err instanceof BackupServiceError)
      return new AppError(
        err.code === "WRONG_PASSWORD"
          ? ErrorCode.Forbidden
          : err.status === 404
            ? ErrorCode.NotFound
            : ErrorCode.Unavailable,
        err.message,
      );
    logger.error({ err }, "restore failed");
    return new AppError(ErrorCode.Internal, "복원 중 오류가 발생했습니다");
  };

  const check = (manifest: BackupManifest) => {
    const compat = checkCompat(manifest, {
      appVersion: config.appVersion,
      journal: config.journal,
    });
    const mk = checkMasterKey(manifest, config.masterKey);
    return { compat, mk };
  };

  const summarize: RestoreService["summarize"] = (manifest, extra) => {
    const { compat, mk } = check(manifest);
    return {
      jobId: extra.jobId,
      appVersion: manifest.appVersion,
      createdAt: manifest.createdAt,
      snapshotTime: extra.snapshotTime,
      publicOrigin: manifest.publicOrigin,
      sources: manifest.sources,
      dbs: manifest.dbs,
      size: extra.size,
      compat,
      masterKey: { ok: mk.ok, message: mk.message },
      originChanged:
        manifest.publicOrigin !== null &&
        extra.currentOrigin !== null &&
        manifest.publicOrigin !== extra.currentOrigin,
    };
  };

  const prepare: RestoreService["prepare"] = async (repo, password, snapshot) => {
    const jobId = `r${randomBytes(9).toString("base64url")}`;
    try {
      const r = await need().restoreFull(repo, password, { snapshot, jobId });
      const { compat, mk } = check(r.manifest);
      if (!compat.ok) throw new AppError(ErrorCode.ValidationFailed, compat.message);
      if (!mk.ok) throw new AppError(ErrorCode.ValidationFailed, mk.message);
      return { jobId, manifest: r.manifest };
    } catch (err) {
      await need()
        .stagingDelete(jobId)
        .catch(() => undefined);
      throw toApp(err);
    }
  };

  /** 지금 내부 토큰 평문을 읽어 둔다 (복원된 DB에 다시 넣는다) */
  const readInstallationSecrets = async () => {
    const out: Array<[string, string]> = [];
    for (const name of INSTALLATION_SECRETS) {
      const v = await deps.secrets.get(name).catch(() => null);
      if (v !== null) out.push([name, v]);
    }
    return out;
  };

  const restoredKey = async (fromArchive: boolean): Promise<Uint8Array> => {
    if (!fromArchive) return config.masterKey.key;
    const raw = await readFile(path.join(config.configDir, "master.key"), "utf8").catch(() => null);
    if (raw === null) throw new Error("복원한 config에 master.key가 없습니다");
    return parseMasterKey(raw, "restored master.key");
  };

  const run = async (p: Prepared, o: MutationMeta & { originChanged: boolean }) => {
    const { mk } = check(p.manifest);
    const carry = await readInstallationSecrets();
    const full = safeJoin(config.stagingDir, path.join(p.jobId, "full"));
    let dataTouched = false;
    try {
      maintenance.setProgress({ phase: "maintenance", message: "서비스를 멈추는 중", error: null });
      if (maintenance.state() === null) await maintenance.enter();

      maintenance.setProgress({ phase: "database", message: "데이터베이스를 복원하는 중" });
      // pg_restore는 한 트랜잭션: 실패하면 그대로다
      await need().dbRestore(p.jobId, "desk");
      dataTouched = true;
      const warnings: string[] = [];
      if (p.manifest.dbs.hindsight) {
        if (config.hindsight)
          await need()
            .dbRestore(p.jobId, "hindsight")
            .catch((err: unknown) =>
              warnings.push(
                `에이전트 메모리 DB 복원 실패: ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
        else warnings.push("memory 프로필이 꺼져 있어 에이전트 메모리 DB는 복원하지 않았습니다");
      }

      // 여기부터는 되돌릴 수 없다: 파일을 쓰는 것들(동기화, 버전 감시, 검색, 폰 연결, 터미널)을 멈춘다
      await deps.haltWrites().catch((err: unknown) => logger.warn({ err }, "halt writers failed"));
      maintenance.setProgress({ phase: "files", message: "파일과 설정을 복원하는 중" });
      const skipped: string[] = [];
      // config는 마지막에: 유지보수 표시 파일이 그 안에 있다 (바꾼 뒤 다시 쓴다)
      const ordered = p.manifest.sources.toSorted(
        (a, b) => Number(a === "config") - Number(b === "config"),
      );
      for (const src of ordered) {
        const dest = config.volumes[src];
        if (dest === undefined) {
          skipped.push(src);
          continue;
        }
        await replaceContents(dest, path.join(full, SNAPSHOT_SRC_ROOT, src));
        if (src === "config") maintenance.persist();
      }
      if (skipped.length > 0)
        warnings.push(
          `gateway가 마운트하지 않은 볼륨은 건너뛰었습니다 (CLI로 복원): ${skipped.join(", ")}`,
        );

      maintenance.setProgress({ phase: "finishing", message: "내부 키를 정리하는 중" });
      const box = await createSecretBox(await restoredKey(mk.fromArchive));
      for (const [name, value] of carry) {
        const ciphertext = box.encrypt(value, name);
        await deps.db
          .insert(schema.secrets)
          .values({ key: name, ciphertext })
          .onConflictDoUpdate({
            target: schema.secrets.key,
            set: { ciphertext, updatedAt: sql`now()` },
          });
      }
      await deps.audit.record({
        action: "backup.full_restore",
        req: o.req,
        sessionId: o.sessionId,
        meta: {
          fromVersion: p.manifest.appVersion,
          createdAt: p.manifest.createdAt,
          sources: p.manifest.sources,
          warnings,
        },
      });
      maintenance.complete({
        at: new Date().toISOString(),
        fromVersion: p.manifest.appVersion,
        originChanged: o.originChanged,
      });
      await need()
        .stagingDelete(p.jobId)
        .catch(() => undefined);
      maintenance.setProgress({
        phase: "restarting",
        message:
          warnings.length === 0
            ? "복원을 마쳤습니다. 다시 시작하는 중"
            : `복원을 마쳤습니다 (${warnings.join(" / ")}). 다시 시작하는 중`,
      });
      logger.warn({ warnings }, "full restore finished; restarting");
      setTimeout(() => deps.exit(), 1500);
    } catch (err) {
      const e = toApp(err);
      logger.error({ err: e.message, dataTouched }, "full restore failed");
      if (!dataTouched) {
        maintenance.setProgress({
          phase: "failed",
          message: "복원하지 못했습니다 (데이터는 그대로입니다)",
          error: e.message,
        });
        await maintenance.leave().catch(() => undefined);
        await need()
          .stagingDelete(p.jobId)
          .catch(() => undefined);
      } else {
        maintenance.setProgress({
          phase: "failed",
          message:
            "복원이 중간에 실패했습니다. 유지보수 모드를 유지합니다. CLI로 다시 복원하세요 (docs/backup.md)",
          error: e.message,
        });
      }
    } finally {
      busy = false;
    }
  };

  const apply: RestoreService["apply"] = (p, o) => {
    if (busy) throw new AppError(ErrorCode.Conflict, "이미 복원 중입니다");
    busy = true;
    maintenance.setProgress({
      phase: "preparing",
      message: "복원을 시작합니다",
      error: null,
      startedAt: new Date().toISOString(),
    });
    void run(p, o);
  };

  return {
    prepare,
    summarize,
    apply,
    running: () => busy,
    fromTarget: async (targetId, snapshot, m) => {
      if (busy) throw new AppError(ErrorCode.Conflict, "이미 복원 중입니다");
      // 저장소 설정을 먼저 확인한다 (틀리면 유지보수 모드에 들어가지 않는다)
      await deps.backup.repoOf(targetId);
      busy = true;
      maintenance.setProgress({
        phase: "pre_backup",
        message: "복원 전에 지금 상태를 백업하는 중",
        error: null,
        startedAt: new Date().toISOString(),
      });
      // 누른 순간부터 유지보수 모드: 복원 전 백업과 스냅샷 내려받기 동안에도 새 변경을 받지 않는다
      await maintenance.enter();
      void (async () => {
        let prepared: Prepared | null = null;
        try {
          const { repo, password } = await deps.backup.repoOf(targetId);
          // 복원 전 현재 상태 자동 백업 (같은 저장소). 실패하면 복원하지 않는다
          const pre = await deps.backup.backupAndWait({ trigger: "pre_restore", targetId });
          if (pre.status !== "ok")
            throw new AppError(
              ErrorCode.Unavailable,
              `복원 전 백업이 실패해 복원하지 않았습니다: ${pre.message ?? ""}`,
            );
          maintenance.setProgress({ phase: "preparing", message: "스냅샷을 내려받는 중" });
          prepared = await prepare(repo, password, snapshot);
          const origin = await deps.publicOrigin();
          busy = false;
          apply(prepared, {
            ...m,
            originChanged:
              prepared.manifest.publicOrigin !== null &&
              origin !== null &&
              prepared.manifest.publicOrigin !== origin,
          });
        } catch (err) {
          busy = false;
          const e = toApp(err);
          maintenance.setProgress({
            phase: "failed",
            message: "복원하지 못했습니다 (데이터는 그대로입니다)",
            error: e.message,
          });
          if (prepared !== null)
            await rm(path.join(config.stagingDir, prepared.jobId), {
              recursive: true,
              force: true,
            }).catch(() => undefined);
          // 데이터는 아직 그대로다: 유지보수 모드를 푼다
          await maintenance.leave().catch(() => undefined);
        }
      })();
    },
  };
}
