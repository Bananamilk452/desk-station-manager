import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** URL-safe 무작위 토큰 */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hmac(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value).digest("base64url");
}

/** 길이가 달라도 시간 차이를 덜 드러내는 문자열 비교 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

// 복구 코드: 혼동되는 문자(0/O, 1/I/L)를 뺀 32자 알파벳, 10자리를 5-5로 나눠 보여준다.
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const RECOVERY_CODE_COUNT = 10;

export function generateRecoveryCode(): string {
  let out = "";
  for (let i = 0; i < 10; i++) out += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/** 입력 정규화: 대소문자/공백/하이픈 무시 */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replaceAll(/[\s-]/g, "");
}

/**
 * 서명된 단기 값 (설정 마법사 진행, 패스워드+패스키 2단계 로그인 등).
 * 형식: base64url(json).hmac — 서버 메모리 상태 없이 쿠키에 담는다.
 */
export function signValue(
  key: Buffer,
  purpose: string,
  payload: Record<string, unknown>,
  ttlMs: number,
  now = Date.now(),
): string {
  const body = Buffer.from(JSON.stringify({ ...payload, p: purpose, exp: now + ttlMs })).toString(
    "base64url",
  );
  return `${body}.${hmac(key, `${purpose}.${body}`)}`;
}

export function verifySignedValue(
  key: Buffer,
  purpose: string,
  token: string | undefined,
  now = Date.now(),
): Record<string, unknown> | null {
  if (token === undefined) return null;
  const [body, mac] = token.split(".");
  if (body === undefined || mac === undefined) return null;
  if (!safeEqual(mac, hmac(key, `${purpose}.${body}`))) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rec: Record<string, unknown> = { ...parsed };
  if (rec["p"] !== purpose || typeof rec["exp"] !== "number" || rec["exp"] < now) return null;
  return rec;
}
