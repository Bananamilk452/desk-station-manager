import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SecretStore } from "../core/secrets.ts";
import { registerSecretValue } from "../core/redact.ts";

// Meilisearch 마스터 키 (T5.1, ADR 027). 최초 기동 때 만들어 다른 시크릿처럼 암호화 저장한다.
// Meilisearch 컨테이너는 시작할 때 평문 키가 필요하므로, 두 컨테이너만 마운트하는 볼륨의 파일(0600)로 넘긴다.

export const MEILI_KEY_NAME = "search.meili_master_key";

export interface MeiliKeyOptions {
  /** 환경변수 MEILI_MASTER_KEY (직접 운영하는 Meilisearch에 붙을 때). 있으면 저장된 키보다 우선 */
  override: string | null;
  /** Meilisearch 컨테이너와 공유하는 키 파일 경로. 없으면 파일을 쓰지 않는다 */
  keyFile: string | null;
}

export async function ensureMeiliKey(
  store: SecretStore,
  opts: MeiliKeyOptions,
): Promise<{ key: string; created: boolean }> {
  let created = false;
  let key = opts.override;
  if (key === null) {
    key = await store.get(MEILI_KEY_NAME);
    if (key === null) {
      key = randomBytes(32).toString("base64url");
      await store.set(MEILI_KEY_NAME, key);
      created = true;
    }
  }
  registerSecretValue(key);
  if (opts.keyFile !== null) await writeKeyFile(opts.keyFile, key);
  return { key, created };
}

/** 내용이 같으면 그대로 두고, 다르면 임시 파일에 쓴 뒤 바꿔 넣는다 (Meilisearch가 반쯤 쓴 파일을 읽지 않게) */
export async function writeKeyFile(file: string, key: string, mode = 0o600): Promise<void> {
  const current = await readFile(file, "utf8").catch(() => null);
  if (current?.trim() === key) return;
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${key}\n`, { mode });
  await chmod(tmp, mode);
  await rename(tmp, file);
}
