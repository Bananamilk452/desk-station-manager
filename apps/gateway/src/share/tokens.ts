import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ShareStatus } from "@desk/shared";

// 공유 링크 토큰과 비밀번호 통과 쿠키 (T11.14, T11.15, ADR 048)

export const TOKEN_BYTES = 32;
/** base64url(32바이트) = 43자 */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const GRANT_COOKIE = "desk_share";
export const GRANT_TTL_MS = 60 * 60_000;

export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 저장된 해시와 상수 시간 비교 */
export function tokenMatches(token: string, storedHash: string): boolean {
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function statusOf(
  link: {
    revokedAt: Date | null;
    expiresAt: Date;
    maxDownloads: number | null;
    downloadCount: number;
  },
  now: Date,
): ShareStatus {
  if (link.revokedAt !== null) return "revoked";
  if (link.expiresAt.getTime() <= now.getTime()) return "expired";
  if (link.maxDownloads !== null && link.downloadCount >= link.maxDownloads) return "exhausted";
  return "active";
}

const mac = (key: Buffer, linkId: string, exp: number, pwHash: string) =>
  createHmac("sha256", key).update(`share-grant:${linkId}:${exp}:${pwHash}`).digest("base64url");

/** 비밀번호를 맞힌 뒤 주는 쿠키 값. 비밀번호 해시가 바뀌면 무효가 된다 */
export function signGrant(key: Buffer, linkId: string, pwHash: string, now: number): string {
  const exp = now + GRANT_TTL_MS;
  return `${linkId}.${exp}.${mac(key, linkId, exp, pwHash)}`;
}

export function verifyGrant(
  key: Buffer,
  value: string | undefined,
  linkId: string,
  pwHash: string,
  now: number,
): boolean {
  if (value === undefined) return false;
  const [id, expRaw, sig, extra] = value.split(".");
  if (id !== linkId || expRaw === undefined || sig === undefined || extra !== undefined)
    return false;
  if (!/^\d{1,15}$/.test(expRaw)) return false;
  const exp = Number(expRaw);
  if (exp < now) return false;
  const expected = Buffer.from(mac(key, linkId, exp, pwHash));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
