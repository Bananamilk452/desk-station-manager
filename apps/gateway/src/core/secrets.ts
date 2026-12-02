import { randomBytes } from "node:crypto";
import { eq, schema, sql, type Database } from "@desk/db";
import webpush from "web-push";
import type { SecretBox } from "./crypto/secretbox.ts";
import { registerSecretValue } from "./redact.ts";

/** `secrets` 테이블 접근. 값은 항상 마스터 키로 암호화되고, AAD는 시크릿 이름이다. */
export interface SecretStore {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<void>;
  /** 주어진 접두사로 시작하는 시크릿 이름 목록 (값은 반환하지 않는다) */
  listKeys: (prefix: string) => Promise<string[]>;
}

export function createSecretStore(db: Database, box: SecretBox): SecretStore {
  return {
    get: async (key) => {
      const row = await db.query.secrets.findFirst({ where: eq(schema.secrets.key, key) });
      return row === undefined ? null : box.decryptString(row.ciphertext, key);
    },
    set: async (key, value) => {
      const ciphertext = box.encrypt(value, key);
      await db
        .insert(schema.secrets)
        .values({ key, ciphertext })
        .onConflictDoUpdate({
          target: schema.secrets.key,
          set: { ciphertext, updatedAt: sql`now()` },
        });
    },
    delete: async (key) => {
      await db.delete(schema.secrets).where(eq(schema.secrets.key, key));
    },
    listKeys: async (prefix) => {
      const rows = await db
        .select({ key: schema.secrets.key })
        .from(schema.secrets)
        .where(sql`starts_with(${schema.secrets.key}, ${prefix})`);
      return rows.map((r) => r.key);
    },
  };
}

export const SESSION_KEY_NAME = "core.session_key";
export const VAPID_KEY_NAME = "core.vapid";

export interface SystemKeys {
  /** 세션 토큰 HMAC, 단기 서명 쿠키에 쓰는 32바이트 키 */
  sessionKey: Buffer;
  vapid: { publicKey: string; privateKey: string };
}

/** 최초 기동 시 세션 키와 VAPID 키를 만들어 암호화 저장하고, 이후엔 읽어 온다 (T1.4). */
export async function ensureSystemKeys(
  store: SecretStore,
): Promise<SystemKeys & { created: string[] }> {
  const created: string[] = [];

  let sessionKeyB64 = await store.get(SESSION_KEY_NAME);
  if (sessionKeyB64 === null) {
    sessionKeyB64 = randomBytes(32).toString("base64");
    await store.set(SESSION_KEY_NAME, sessionKeyB64);
    created.push(SESSION_KEY_NAME);
  }

  let vapidRaw = await store.get(VAPID_KEY_NAME);
  if (vapidRaw === null) {
    const keys = webpush.generateVAPIDKeys();
    vapidRaw = JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey });
    await store.set(VAPID_KEY_NAME, vapidRaw);
    created.push(VAPID_KEY_NAME);
  }
  const vapid = parseVapid(vapidRaw);

  registerSecretValue(sessionKeyB64);
  registerSecretValue(vapid.privateKey);
  return { sessionKey: Buffer.from(sessionKeyB64, "base64"), vapid, created };
}

function parseVapid(raw: string): SystemKeys["vapid"] {
  const value: unknown = JSON.parse(raw);
  if (
    value !== null &&
    typeof value === "object" &&
    "publicKey" in value &&
    "privateKey" in value &&
    typeof value.publicKey === "string" &&
    typeof value.privateKey === "string"
  ) {
    return { publicKey: value.publicKey, privateKey: value.privateKey };
  }
  throw new Error("저장된 VAPID 키 형식이 올바르지 않습니다");
}
