import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateWebhookSecret,
  hashSecret,
  presentedSecret,
  secretMatches,
  signBody,
  verifySignature,
} from "./webhook.ts";

// 🔒 웹훅 인증 (T12.5)

describe("secret 방식", () => {
  it("32바이트 무작위 시크릿, 해시만 비교", () => {
    const s = generateWebhookSecret();
    expect(s).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(generateWebhookSecret()).not.toBe(s);
    const h = hashSecret(s);
    expect(h).not.toContain(s);
    expect(secretMatches(s, h)).toBe(true);
    expect(secretMatches(`${s}x`, h)).toBe(false);
    expect(secretMatches(null, h)).toBe(false);
    expect(secretMatches(s, null)).toBe(false);
    expect(secretMatches("x".repeat(600), h)).toBe(false);
  });
  it("헤더 또는 Bearer", () => {
    expect(presentedSecret({ secret: "abc", authorization: undefined })).toBe("abc");
    expect(presentedSecret({ secret: undefined, authorization: "Bearer xyz" })).toBe("xyz");
    expect(presentedSecret({ secret: undefined, authorization: "Basic xyz" })).toBeNull();
  });
});

describe("hmac 방식", () => {
  const secret = "whsec_test";
  const body = '{"a":1}';
  const nowSec = 1_800_000_000;
  const ts = String(nowSec);

  it("timestamp.body 서명, ±5분", () => {
    const sig = `sha256=${signBody(secret, ts, body)}`;
    const base = { secret, body, timestamp: ts, signature: sig, githubSignature: null, nowSec };
    expect(verifySignature(base)).toBe("ok");
    expect(verifySignature({ ...base, body: '{"a":2}' })).toBe("bad");
    expect(verifySignature({ ...base, nowSec: nowSec + 301 })).toBe("stale");
    expect(verifySignature({ ...base, timestamp: "abc" })).toBe("bad");
    expect(verifySignature({ ...base, secret: null })).toBe("bad");
    expect(verifySignature({ ...base, signature: null, timestamp: null })).toBe("missing");
  });

  it("GitHub 형식 (본문만 서명)", () => {
    const gh = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(
      verifySignature({
        secret,
        body,
        timestamp: null,
        signature: null,
        githubSignature: gh,
        nowSec,
      }),
    ).toBe("ok");
    expect(
      verifySignature({
        secret,
        body: "x",
        timestamp: null,
        signature: null,
        githubSignature: gh,
        nowSec,
      }),
    ).toBe("bad");
  });
});
