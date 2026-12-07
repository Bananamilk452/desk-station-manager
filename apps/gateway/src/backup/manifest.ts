import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MIGRATIONS_DIR } from "@desk/db";
import { checkCompat as checkCompatCore, type CompatResult } from "@desk/backup/compat";
import type { BackupManifest, MigrationLevel } from "@desk/backup/contract";
import { z } from "zod";
import type { MasterKeySource } from "../core/crypto/master-key.ts";

export type { CompatResult };

// 백업 매니페스트와 복원 호환성 검사 (SPEC 7.22, ADR 054) 🔒

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), when: z.number(), tag: z.string() })),
});
export type Journal = z.infer<typeof journalSchema>;

export function readJournal(dir = MIGRATIONS_DIR): Journal {
  return journalSchema.parse(
    JSON.parse(readFileSync(path.join(dir, "meta", "_journal.json"), "utf8")),
  );
}

/** 이 코드가 아는 마이그레이션 수준 (기동 때 모두 적용된다) */
export function migrationLevel(journal: Journal): MigrationLevel {
  const last = journal.entries.at(-1);
  return { count: journal.entries.length, last: last?.tag ?? null };
}

/** 마스터 키 지문: 키를 드러내지 않고 같은 키인지만 비교한다 */
export function masterKeyFingerprint(key: Uint8Array): string {
  return createHmac("sha256", Buffer.from(key))
    .update("desk-master-key-fingerprint-v1")
    .digest("hex")
    .slice(0, 32);
}

/** 백업 버전 호환성 (T14.10). 규칙은 CLI 복원과 같다 (`@desk/backup/compat`) */
export function checkCompat(
  manifest: Pick<BackupManifest, "appVersion" | "migration">,
  current: { appVersion: string; journal: Journal },
): CompatResult {
  return checkCompatCore(manifest, {
    appVersion: current.appVersion,
    tags: current.journal.entries.map((e) => e.tag),
  });
}

const EXPLICIT: readonly MasterKeySource[] = ["env", "docker-secret"];

export interface MasterKeyCheck {
  ok: boolean;
  /** true면 백업의 config/master.key를 쓰고, false면 지금 키(환경변수)를 그대로 쓴다 */
  fromArchive: boolean;
  message: string;
}

/**
 * 마스터 키 호환성 🔒. 시크릿은 백업 때의 마스터 키로 암호화되어 있다.
 * - 지금 서버가 환경변수/Docker secret 키를 쓰면 그 키가 백업의 키와 같아야 한다(환경변수가 config 파일보다 우선한다).
 * - 백업한 서버가 환경변수 키를 썼으면 키가 백업에 없다: 같은 키를 환경변수로 준 뒤에만 복원한다.
 */
export function checkMasterKey(
  manifest: Pick<BackupManifest, "masterKey">,
  current: { source: MasterKeySource; fingerprint: string },
): MasterKeyCheck {
  const same = manifest.masterKey.fingerprint === current.fingerprint;
  if (EXPLICIT.includes(current.source)) {
    return same
      ? { ok: true, fromArchive: false, message: "설정된 마스터 키가 백업과 같습니다" }
      : {
          ok: false,
          fromArchive: false,
          message:
            "MASTER_KEY(또는 Docker secret)가 백업의 마스터 키와 다릅니다. 환경변수를 지우거나 이전 서버의 키로 바꾼 뒤 다시 시작하세요",
        };
  }
  if (EXPLICIT.includes(manifest.masterKey.source))
    return {
      ok: false,
      fromArchive: false,
      message:
        "백업한 서버는 마스터 키를 환경변수/Docker secret으로 받아 백업에 키가 없습니다. 같은 키를 MASTER_KEY로 설정하고 다시 시작한 뒤 복원하세요",
    };
  return { ok: true, fromArchive: true, message: "백업에 든 마스터 키를 씁니다" };
}
