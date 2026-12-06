import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// 자동화 웹훅 인증 (SPEC 7.20, T12.5, ADR 050) 🔒
// - secret 방식: `X-Desk-Webhook-Secret: <시크릿>` 또는 `Authorization: Bearer <시크릿>`. 서버는 SHA-256만 저장한다.
// - hmac 방식: `X-Desk-Timestamp: <unix 초>` + `X-Desk-Signature: sha256=<hex>`,
//   서명 = HMAC-SHA256(시크릿, `<timestamp>.<원문 본문>`). 시각은 ±5분 안이어야 한다(재전송 방지).
//   GitHub 형식 `X-Hub-Signature-256: sha256=<hex>`(본문만 서명)도 받는다. 이 방식은 시크릿 원문이 필요해
//   `secrets`에 마스터 키로 암호화해 둔다.

export const WEBHOOK_SECRET_BYTES = 32;
export const SIGNATURE_TOLERANCE_SEC = 300;
/** 본문 크기 상한 */
export const WEBHOOK_MAX_BODY = 64 * 1024;

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(WEBHOOK_SECRET_BYTES).toString("base64url")}`;
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const x = Buffer.from(a.toLowerCase(), "hex");
  const y = Buffer.from(b.toLowerCase(), "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** secret 방식: 받은 시크릿의 해시를 저장된 해시와 상수 시간으로 비교한다 */
export function secretMatches(given: string | null, storedHash: string | null): boolean {
  if (given === null || storedHash === null || given.length > 512) return false;
  return safeEqualHex(hashSecret(given), storedHash);
}

export function signBody(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

export type HmacVerdict = "ok" | "missing" | "stale" | "bad";

function strip(s: string): string {
  return s.startsWith("sha256=") ? s.slice(7) : s;
}

/** hmac 방식 검증 */
export function verifySignature(opts: {
  secret: string | null;
  body: string;
  timestamp: string | null;
  signature: string | null;
  githubSignature: string | null;
  nowSec: number;
}): HmacVerdict {
  if (opts.secret === null) return "bad";
  if (opts.signature !== null && opts.timestamp !== null) {
    if (!/^\d{1,12}$/.test(opts.timestamp)) return "bad";
    if (Math.abs(opts.nowSec - Number(opts.timestamp)) > SIGNATURE_TOLERANCE_SEC) return "stale";
    const expected = signBody(opts.secret, opts.timestamp, opts.body);
    return safeEqualHex(expected, strip(opts.signature)) ? "ok" : "bad";
  }
  if (opts.githubSignature !== null) {
    const expected = createHmac("sha256", opts.secret).update(opts.body, "utf8").digest("hex");
    return safeEqualHex(expected, strip(opts.githubSignature)) ? "ok" : "bad";
  }
  return "missing";
}

/** 받은 시크릿 (헤더 또는 Bearer) */
export function presentedSecret(headers: {
  secret: string | undefined;
  authorization: string | undefined;
}): string | null {
  if (headers.secret !== undefined && headers.secret !== "") return headers.secret.trim();
  const auth = headers.authorization;
  if (auth !== undefined && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return null;
}
