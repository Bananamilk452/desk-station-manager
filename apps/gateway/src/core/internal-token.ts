import { randomBytes, timingSafeEqual } from "node:crypto";
import { writeKeyFile } from "../search/key.ts";
import { registerSecretValue } from "./redact.ts";
import type { SecretStore } from "./secrets.ts";

// 내부 서비스 토큰 (docrunner, Hindsight, LLM 프록시: ADR 033, 036) 🔒
// 최초 기동 때 만들어 암호화 저장하고, 상대 컨테이너가 읽을 파일(0600)이 필요하면 공유 볼륨에 쓴다. 로그에서는 가린다.

export async function ensureInternalToken(
  store: SecretStore,
  name: string,
  file: string | null,
  /** 파일 권한. 다른 UID의 컨테이너(docrunner 10001)가 그룹으로 읽어야 하면 0o640 */
  mode = 0o600,
): Promise<{ token: string; created: boolean }> {
  let token = await store.get(name);
  let created = false;
  if (token === null) {
    token = randomBytes(32).toString("base64url");
    await store.set(name, token);
    created = true;
  }
  registerSecretValue(token);
  if (file !== null) await writeKeyFile(file, token, mode);
  return { token, created };
}

/** `Authorization: Bearer <token>`을 상수 시간으로 비교한다 */
export function bearerMatches(header: string | undefined | null, token: string): boolean {
  if (header === undefined || header === null) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (m === null) return false;
  const a = Buffer.from(m[1] ?? "");
  const b = Buffer.from(token);
  if (a.length !== b.length) {
    // 길이가 달라도 비교 시간을 비슷하게 맞춘다
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}
