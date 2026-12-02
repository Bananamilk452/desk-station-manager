import { describe, expect, it } from "vitest";
import { checkPasswordPolicy, hashPassword, verifyPassword } from "./password.ts";
import { LoginLimiter, type BackoffPolicy } from "./rate-limit.ts";
import {
  generateRecoveryCode,
  normalizeRecoveryCode,
  safeEqual,
  signValue,
  verifySignedValue,
} from "./tokens.ts";

describe("패스워드 정책", () => {
  it("12자 미만을 거부한다", () => {
    expect(checkPasswordPolicy("short-pass1").ok).toBe(false);
    expect(checkPasswordPolicy("twelve-chars").ok).toBe(true);
  });

  it("코드 포인트로 센다 (한글 12자 허용, 이모지 1자로 계산)", () => {
    expect(checkPasswordPolicy("가나다라마바사아자차카타").ok).toBe(true);
    expect(checkPasswordPolicy("😀😀😀😀😀😀😀😀😀😀😀🙂").ok).toBe(true);
    expect(checkPasswordPolicy("😀😀😀😀😀😀").ok).toBe(false);
  });

  it("같은 문자 반복과 너무 긴 값을 거부한다", () => {
    expect(checkPasswordPolicy("aaaaaaaaaaaaaaaa").ok).toBe(false);
    expect(checkPasswordPolicy("x".repeat(100) + "y".repeat(200)).ok).toBe(false);
  });
});

describe("argon2id 해시", () => {
  it("argon2id로 해시하고 검증한다", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(h, "correct horse battery")).toBe(true);
    expect(await verifyPassword(h, "wrong horse battery!")).toBe(false);
  });

  it("유니코드 정규화(NFC/NFD)가 달라도 같은 패스워드로 본다", async () => {
    const nfc = "한글패스워드입니다요".normalize("NFC");
    const h = await hashPassword(nfc);
    expect(await verifyPassword(h, nfc.normalize("NFD"))).toBe(true);
  });

  it("깨진 해시는 예외 없이 false", async () => {
    expect(await verifyPassword("not-a-hash", "whatever-password")).toBe(false);
  });
});

describe("복구 코드", () => {
  it("형식과 정규화", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(code).not.toMatch(/[01OIL]/);
    expect(normalizeRecoveryCode(` ${code.toLowerCase()} `)).toBe(code.replace("-", ""));
  });

  it("충분히 무작위다", () => {
    const set = new Set(Array.from({ length: 200 }, generateRecoveryCode));
    expect(set.size).toBe(200);
  });
});

describe("서명 값", () => {
  const key = Buffer.alloc(32, 7);

  it("서명/검증, 목적과 만료를 확인한다", () => {
    const t = signValue(key, "setup", { a: 1 }, 1000, 0);
    expect(verifySignedValue(key, "setup", t, 500)).toMatchObject({ a: 1 });
    expect(verifySignedValue(key, "other", t, 500)).toBeNull();
    expect(verifySignedValue(key, "setup", t, 1001)).toBeNull();
    expect(verifySignedValue(Buffer.alloc(32, 8), "setup", t, 500)).toBeNull();
  });

  it("변조를 거부한다", () => {
    const t = signValue(key, "setup", { a: 1 }, 1000, 0);
    const [body, mac] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ a: 2, p: "setup", exp: 9e15 })).toString(
      "base64url",
    );
    expect(verifySignedValue(key, "setup", `${forged}.${mac}`, 0)).toBeNull();
    expect(verifySignedValue(key, "setup", `${body}.x${mac}`, 0)).toBeNull();
    expect(verifySignedValue(key, "setup", "garbage", 0)).toBeNull();
    expect(verifySignedValue(key, "setup", undefined, 0)).toBeNull();
  });

  it("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("LoginLimiter", () => {
  const policy: BackoffPolicy = {
    freeFailures: 3,
    baseDelayMs: 1000,
    maxDelayMs: 8000,
    maxAttemptsPerWindow: 100,
    windowMs: 60_000,
    forgetAfterMs: 3_600_000,
  };

  it("무료 실패 이후 지수적으로 잠금 시간이 늘고 상한에서 멈춘다", () => {
    let now = 0;
    const l = new LoginLimiter(policy, () => now);
    const keys = ["ip:1.2.3.4", "account:owner"];
    for (let i = 0; i < 3; i++) {
      expect(l.check(keys).allowed).toBe(true);
      l.fail(keys);
    }
    expect(l.check(keys).allowed).toBe(true);
    l.fail(keys); // 4번째 실패 → 1초 잠금
    expect(l.check(keys)).toEqual({ allowed: false, retryAfterMs: 1000, reason: "locked" });
    now += 1000;
    expect(l.check(keys).allowed).toBe(true);
    l.fail(keys); // 5번째 → 2초
    expect(l.check(keys)).toMatchObject({ retryAfterMs: 2000 });
    now += 2000;
    l.check(keys);
    l.fail(keys); // 6번째 → 4초
    now += 4000;
    l.check(keys);
    l.fail(keys); // 7번째 → 8초
    now += 8000;
    l.check(keys);
    l.fail(keys); // 8번째 → 상한 8초
    expect(l.check(keys)).toMatchObject({ retryAfterMs: 8000 });
  });

  it("성공하면 실패 횟수를 초기화한다", () => {
    const l = new LoginLimiter(policy, () => 0);
    l.fail(["k"]);
    l.fail(["k"]);
    l.succeed(["k"]);
    expect(l.failures("k")).toBe(0);
  });

  it("IP가 바뀌어도 계정 키로 막는다", () => {
    let now = 0;
    const l = new LoginLimiter(policy, () => now);
    for (let i = 0; i < 4; i++) l.fail([`ip:10.0.0.${i}`, "account:owner"]);
    expect(l.check(["ip:10.0.0.99", "account:owner"]).allowed).toBe(false);
    now += 10;
  });

  it("분당 시도 수를 제한한다", () => {
    let now = 0;
    const l = new LoginLimiter({ ...policy, maxAttemptsPerWindow: 2 }, () => now);
    expect(l.check(["ip:a"]).allowed).toBe(true);
    expect(l.check(["ip:a"]).allowed).toBe(true);
    expect(l.check(["ip:a"])).toMatchObject({ allowed: false, reason: "rate" });
    now += 60_000;
    expect(l.check(["ip:a"]).allowed).toBe(true);
  });

  it("오래된 실패는 잊는다", () => {
    let now = 0;
    const l = new LoginLimiter(policy, () => now);
    l.fail(["k"]);
    now += 3_600_001;
    expect(l.failures("k")).toBe(0);
  });
});
