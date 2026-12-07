// 로그인 브루트포스 방어 (T1.21, SPEC 6.3).
// - 키(IP, 계정)별 연속 실패 횟수에 따라 지수 백오프로 잠근다.
// - 키별 고정 창 rate limit (분당 시도 수)도 함께 건다.
// 단일 gateway 프로세스 전제라 메모리에 둔다. 재시작하면 초기화된다 (ADR 007).

export interface BackoffPolicy {
  /** 이 횟수까지의 연속 실패는 잠그지 않는다 */
  freeFailures: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** 분당 최대 시도 수 (성공 포함) */
  maxAttemptsPerWindow: number;
  windowMs: number;
  /** 마지막 실패 후 이 시간이 지나면 실패 횟수를 잊는다 */
  forgetAfterMs: number;
}

export const DEFAULT_LOGIN_POLICY: BackoffPolicy = {
  freeFailures: 4,
  baseDelayMs: 1_000,
  maxDelayMs: 15 * 60_000,
  maxAttemptsPerWindow: 10,
  windowMs: 60_000,
  forgetAfterMs: 24 * 60 * 60_000,
};

interface Entry {
  failures: number;
  lastFailureAt: number;
  lockedUntil: number;
  windowStart: number;
  windowCount: number;
}

export type LimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number; reason: "locked" | "rate" };

export class LoginLimiter {
  readonly #entries = new Map<string, Entry>();
  readonly #policy: BackoffPolicy;
  readonly #now: () => number;

  constructor(policy: BackoffPolicy = DEFAULT_LOGIN_POLICY, now: () => number = Date.now) {
    this.#policy = policy;
    this.#now = now;
  }

  #get(key: string): Entry {
    const now = this.#now();
    let e = this.#entries.get(key);
    if (e !== undefined && e.failures > 0 && now - e.lastFailureAt > this.#policy.forgetAfterMs) {
      e = undefined;
    }
    if (e === undefined) {
      e = { failures: 0, lastFailureAt: 0, lockedUntil: 0, windowStart: now, windowCount: 0 };
      this.#entries.set(key, e);
    }
    return e;
  }

  /** 시도 전에 호출한다. 허용되면 시도 횟수를 센다. 여러 키 중 하나라도 막히면 막는다. */
  check(keys: string[]): LimitDecision {
    const now = this.#now();
    let worst: LimitDecision = { allowed: true };
    for (const key of keys) {
      const e = this.#get(key);
      if (e.lockedUntil > now) {
        const retry = e.lockedUntil - now;
        if (worst.allowed || retry > worst.retryAfterMs)
          worst = { allowed: false, retryAfterMs: retry, reason: "locked" };
        continue;
      }
      if (now - e.windowStart >= this.#policy.windowMs) {
        e.windowStart = now;
        e.windowCount = 0;
      }
      if (e.windowCount >= this.#policy.maxAttemptsPerWindow) {
        const retry = e.windowStart + this.#policy.windowMs - now;
        if (worst.allowed || retry > worst.retryAfterMs)
          worst = { allowed: false, retryAfterMs: retry, reason: "rate" };
      }
    }
    if (worst.allowed) {
      for (const key of keys) this.#get(key).windowCount++;
    }
    return worst;
  }

  /** 실패를 기록한다. 연속 실패 횟수(가장 큰 값)를 돌려준다. */
  fail(keys: string[]): number {
    const now = this.#now();
    let max = 0;
    for (const key of keys) {
      const e = this.#get(key);
      e.failures++;
      e.lastFailureAt = now;
      const over = e.failures - this.#policy.freeFailures;
      if (over > 0) {
        const delay = Math.min(this.#policy.baseDelayMs * 2 ** (over - 1), this.#policy.maxDelayMs);
        e.lockedUntil = now + delay;
      }
      max = Math.max(max, e.failures);
    }
    return max;
  }

  succeed(keys: string[]): void {
    for (const key of keys) {
      const e = this.#get(key);
      e.failures = 0;
      e.lockedUntil = 0;
    }
  }

  failures(key: string): number {
    return this.#get(key).failures;
  }

  reset(): void {
    this.#entries.clear();
  }

  /** 잠기지 않았고 창이 지난 항목을 지운다 (공개 경로처럼 키가 계속 늘 수 있는 곳에서 주기적으로 부른다) */
  prune(): void {
    const now = this.#now();
    for (const [key, e] of this.#entries) {
      const idle = now - Math.max(e.lastFailureAt, e.windowStart);
      if (e.lockedUntil <= now && now - e.windowStart >= this.#policy.windowMs) {
        if (e.failures === 0 || idle > this.#policy.forgetAfterMs) this.#entries.delete(key);
      }
    }
  }

  get size(): number {
    return this.#entries.size;
  }
}
