import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateToken,
  GRANT_TTL_MS,
  hashToken,
  signGrant,
  statusOf,
  TOKEN_RE,
  tokenMatches,
  verifyGrant,
} from "./tokens.ts";

// 🔒 T11.14, T11.15: 토큰(32바이트 무작위, 해시만 저장), 상태 판정, 비밀번호 통과 쿠키

describe("share tokens", () => {
  it("generates 32-byte random tokens and compares only against the stored hash", () => {
    const t = generateToken();
    expect(t).toMatch(TOKEN_RE);
    expect(Buffer.from(t, "base64url").length).toBe(32);
    expect(generateToken()).not.toBe(t);
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(t);
    expect(tokenMatches(t, h)).toBe(true);
    expect(tokenMatches(generateToken(), h)).toBe(false);
    expect(tokenMatches(t, "00")).toBe(false);
  });

  it("derives the status: revoked > expired > exhausted > active", () => {
    const now = new Date("2026-12-07T00:00:00Z");
    const base = {
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 1000),
      maxDownloads: null,
      downloadCount: 0,
    };
    expect(statusOf(base, now)).toBe("active");
    expect(statusOf({ ...base, maxDownloads: 2, downloadCount: 2 }, now)).toBe("exhausted");
    expect(statusOf({ ...base, expiresAt: now }, now)).toBe("expired");
    expect(statusOf({ ...base, revokedAt: now, expiresAt: now }, now)).toBe("revoked");
  });

  it("signs grant cookies bound to the link, password hash and expiry", () => {
    const key = randomBytes(32);
    const t0 = 1_000_000;
    const v = signGrant(key, "link-1", "$argon2id$x", t0);
    expect(verifyGrant(key, v, "link-1", "$argon2id$x", t0 + 1000)).toBe(true);
    expect(verifyGrant(key, v, "link-2", "$argon2id$x", t0)).toBe(false);
    expect(verifyGrant(key, v, "link-1", "$argon2id$y", t0)).toBe(false);
    expect(verifyGrant(key, v, "link-1", "$argon2id$x", t0 + GRANT_TTL_MS + 1)).toBe(false);
    expect(verifyGrant(randomBytes(32), v, "link-1", "$argon2id$x", t0)).toBe(false);
    const [id, , sig] = v.split(".");
    expect(
      verifyGrant(key, `${id}.${t0 + 10 * GRANT_TTL_MS}.${sig}`, "link-1", "$argon2id$x", t0),
    ).toBe(false);
    expect(verifyGrant(key, undefined, "link-1", "$argon2id$x", t0)).toBe(false);
  });
});
