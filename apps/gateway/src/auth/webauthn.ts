import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { randomToken } from "./tokens.ts";
import { isLocalhostOrigin } from "../security/request-info.ts";

// 패스키 (T1.10, T1.16). @simplewebauthn/server 호출은 이 어댑터를 통해서만 한다 (테스트에서 교체).

export type WebAuthnAdapter = {
  generateRegistrationOptions: typeof generateRegistrationOptions;
  verifyRegistrationResponse: typeof verifyRegistrationResponse;
  generateAuthenticationOptions: typeof generateAuthenticationOptions;
  verifyAuthenticationResponse: typeof verifyAuthenticationResponse;
};

export const simpleWebAuthn: WebAuthnAdapter = {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
};

export const RP_NAME = "Desk Station";

/**
 * WebAuthn에 쓸 origin. RP ID는 이 origin의 호스트명이다 (SPEC 6.3: 공개 주소가 바뀌면 패스키가 무효).
 * - 공개 주소가 없으면 현재 접속 origin
 * - 현재 접속 호스트가 공개 주소와 같으면 공개 주소
 * - localhost 개발 접속이면 현재 origin
 * - 그 밖에는 공개 주소 (브라우저가 거부하므로 공개 주소로 접속하라고 안내)
 */
export function webauthnOrigin(selfOrigin: string, publicOrigin: string | null): string {
  if (publicOrigin === null) return selfOrigin;
  const selfHost = new URL(selfOrigin).hostname;
  if (selfHost === new URL(publicOrigin).hostname) return publicOrigin;
  if (isLocalhostOrigin(selfOrigin)) return selfOrigin;
  return publicOrigin;
}

export function rpIdOf(origin: string): string {
  return new URL(origin).hostname;
}

export type ChallengePurpose = "register" | "login" | "reauth";

interface PendingChallenge {
  challenge: string;
  purpose: ChallengePurpose;
  origin: string;
  expiresAt: number;
}

/** 1회용 챌린지 저장소. 쿠키에는 핸들만 담고, 챌린지는 꺼내는 순간 지운다 (재사용 방지). */
export class ChallengeStore {
  readonly #items = new Map<string, PendingChallenge>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(ttlMs = 5 * 60_000, now: () => number = Date.now) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  put(purpose: ChallengePurpose, challenge: string, origin: string): string {
    this.#sweep();
    if (this.#items.size > 1000) throw new Error("too many pending challenges");
    const handle = randomToken(16);
    this.#items.set(handle, { challenge, purpose, origin, expiresAt: this.#now() + this.#ttlMs });
    return handle;
  }

  take(handle: string | undefined, purpose: ChallengePurpose): PendingChallenge | null {
    if (handle === undefined) return null;
    const item = this.#items.get(handle);
    this.#items.delete(handle);
    if (item === undefined || item.purpose !== purpose || item.expiresAt <= this.#now())
      return null;
    return item;
  }

  #sweep(): void {
    const t = this.#now();
    for (const [k, v] of this.#items) if (v.expiresAt <= t) this.#items.delete(k);
  }
}

export const CHALLENGE_COOKIE = "desk_wa";
