import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** 마스터 키 길이 (XChaCha20-Poly1305 키 = 32바이트) */
export const MASTER_KEY_BYTES = 32;
export const DEFAULT_DOCKER_SECRET_PATH = "/run/secrets/desk_master_key";
export const MASTER_KEY_FILENAME = "master.key";

export type MasterKeySource = "env" | "docker-secret" | "config-file" | "generated";

export interface MasterKey {
  key: Uint8Array;
  source: MasterKeySource;
  /** 파일에서 읽었거나 생성한 경우의 경로 */
  path?: string;
}

export class MasterKeyError extends Error {
  override name = "MasterKeyError";
}

export interface LoadMasterKeyOptions {
  /** `MASTER_KEY` 환경변수 값 (base64 또는 hex, 32바이트) */
  envValue?: string | undefined;
  /** Docker secret 파일 경로 (`MASTER_KEY_FILE`, 기본 /run/secrets/desk_master_key) */
  secretFile?: string | undefined;
  /** 설정 볼륨 디렉터리 (`CONFIG_DIR`) */
  configDir: string;
}

/** base64(표준/URL-safe) 또는 64자리 hex 문자열을 32바이트 키로 해석한다. 값은 에러 메시지에 넣지 않는다. */
export function parseMasterKey(raw: string, origin: string): Uint8Array {
  const value = raw.trim();
  let bytes: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    bytes = Buffer.from(value, "hex");
  } else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    bytes = Buffer.from(value.replaceAll("-", "+").replaceAll("_", "/"), "base64");
  } else {
    throw new MasterKeyError(`${origin}: 마스터 키 형식이 올바르지 않습니다 (base64 또는 hex)`);
  }
  if (bytes.length !== MASTER_KEY_BYTES) {
    throw new MasterKeyError(`${origin}: 마스터 키는 ${MASTER_KEY_BYTES}바이트여야 합니다`);
  }
  return new Uint8Array(bytes);
}

function readKeyFile(path: string, origin: string): Uint8Array {
  return parseMasterKey(readFileSync(path, "utf8"), origin);
}

/**
 * 마스터 키를 찾는다. 우선순위: 환경변수 → Docker secret → 설정 볼륨 파일 → 새로 생성(0600 파일 저장).
 * 이 키를 잃으면 시크릿을 복구할 수 없다 (SPEC 5.3).
 */
export function loadMasterKey(options: LoadMasterKeyOptions): MasterKey {
  if (options.envValue !== undefined && options.envValue.trim() !== "") {
    return { key: parseMasterKey(options.envValue, "MASTER_KEY"), source: "env" };
  }

  const secretFile = options.secretFile ?? DEFAULT_DOCKER_SECRET_PATH;
  if (existsSync(secretFile)) {
    return {
      key: readKeyFile(secretFile, "MASTER_KEY_FILE"),
      source: "docker-secret",
      path: secretFile,
    };
  }
  if (options.secretFile !== undefined) {
    throw new MasterKeyError("MASTER_KEY_FILE: 파일을 찾을 수 없습니다");
  }

  const filePath = join(options.configDir, MASTER_KEY_FILENAME);
  if (existsSync(filePath)) {
    tightenPermissions(filePath);
    return { key: readKeyFile(filePath, filePath), source: "config-file", path: filePath };
  }

  const key = new Uint8Array(randomBytes(MASTER_KEY_BYTES));
  mkdirSync(dirname(filePath), { recursive: true });
  // wx: 동시에 두 프로세스가 만들면 하나는 실패하게 한다.
  writeFileSync(filePath, `${Buffer.from(key).toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  tightenPermissions(filePath);
  return { key, source: "generated", path: filePath };
}

function tightenPermissions(path: string): void {
  if (process.platform === "win32") return;
  const mode = statSync(path).mode & 0o777;
  if (mode !== 0o600) chmodSync(path, 0o600);
}
