import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// API 토큰 (T13.12, ADR 053) 🔒
// - 형식: `dsk_cap_` + base64url(32바이트). 앞부분으로 범위를 알 수 있게 하고 시크릿 스캐너가 찾기 쉽게 한다.
// - 저장은 SHA-256 hex만. 발급 응답에서 한 번만 원문을 보여 준다.
// - 비교는 해시를 상수 시간으로 한다. 로그에는 앞 12자(`prefixOf`)만 남긴다.

export const API_TOKEN_PREFIX = "dsk_cap_";
export const API_TOKEN_RE = /^dsk_cap_[A-Za-z0-9_-]{43}$/;

export function generateApiToken(): string {
  return `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 저장된 해시와 상수 시간으로 비교한다 */
export function apiTokenMatches(token: string, storedHash: string): boolean {
  const a = Buffer.from(hashApiToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 화면/감사 로그용 앞부분 (`dsk_cap_` + 4자) */
export function prefixOf(token: string): string {
  return token.slice(0, API_TOKEN_PREFIX.length + 4);
}

/**
 * `Authorization: Bearer <token>`에서 토큰을 꺼낸다. 형식이 틀리면 null (DB를 보지 않는다).
 * 대소문자를 무시하는 `bearer`와 앞뒤 공백을 허용한다.
 */
export function parseBearer(header: string | undefined | null): string | null {
  if (typeof header !== "string" || header.length > 200) return null;
  const m = /^\s*bearer\s+(\S+)\s*$/i.exec(header);
  const token = m?.[1];
  return token !== undefined && API_TOKEN_RE.test(token) ? token : null;
}
