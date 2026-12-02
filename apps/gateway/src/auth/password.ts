import { hash, verify } from "@node-rs/argon2";

// 패스워드 정책 (SPEC 6.2-3): 길이 중심, 최소 12자. 문자 종류 강제는 하지 않는다 (NIST SP 800-63B).
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

export type PasswordPolicyResult = { ok: true } | { ok: false; reason: string };

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

/** 사람이 보는 글자(grapheme) 수. 한글/이모지 패스워드도 글자 단위로 센다. */
export function graphemeLength(value: string): number {
  let n = 0;
  for (const _ of segmenter.segment(value)) n++;
  return n;
}


export function checkPasswordPolicy(password: string): PasswordPolicyResult {
  const length = graphemeLength(password.normalize("NFC"));
  if (length < PASSWORD_MIN_LENGTH) {
    return { ok: false, reason: `패스워드는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다` };
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: `패스워드는 ${PASSWORD_MAX_LENGTH}자 이하여야 합니다` };
  }
  if (new Set(password).size === 1) {
    return { ok: false, reason: "같은 문자만 반복한 패스워드는 쓸 수 없습니다" };
  }
  return { ok: true };
}

// argon2id (@node-rs/argon2 기본값: m=19456 KiB, t=2, p=1 — OWASP 권장 최소치)
export async function hashPassword(password: string): Promise<string> {
  return hash(password.normalize("NFC"));
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password.normalize("NFC"));
  } catch {
    return false;
  }
}

/** 해시가 없을 때도 비슷한 시간이 걸리게 하는 더미 검증 (계정 존재 여부 타이밍 노출 방지) */
let dummyHash: Promise<string> | null = null;
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHash ??= hash("dummy-password-for-timing");
  await verify(await dummyHash, password).catch(() => false);
  return false;
}
