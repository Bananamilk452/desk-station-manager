import { AsyncLocalStorage } from "node:async_hooks";

// 자동화 출처 (SPEC 7.20 안전장치, T12.10). 자동화 단계가 실행되는 동안의 비동기 문맥에 규칙/실행/깊이를 담아,
// 그 안에서 일어난 트리거 이벤트가 같은 규칙을 다시 일으키지 않게 하고 연쇄 깊이를 센다.
// 파일 변경처럼 나중에(감시자) 오는 이벤트는 자동화가 쓴 경로를 잠시 기억해 출처를 붙인다.

export interface AutomationOrigin {
  ruleId: string | null;
  runId: string;
  depth: number;
}

export const automationContext = new AsyncLocalStorage<AutomationOrigin>();

/** 자동화가 쓴 경로 → 출처 (감시자 이벤트가 늦게 와도 알아본다) */
export class RecentWrites {
  readonly #items = new Map<string, { origin: AutomationOrigin; at: number }>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(ttlMs = 60_000, now: () => number = Date.now) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  note(path: string, origin: AutomationOrigin): void {
    this.#items.set(path, { origin, at: this.#now() });
    if (this.#items.size > 2000) this.prune();
  }

  get(path: string): AutomationOrigin | null {
    const hit = this.#items.get(path);
    if (hit === undefined) return null;
    if (this.#now() - hit.at > this.#ttlMs) {
      this.#items.delete(path);
      return null;
    }
    return hit.origin;
  }

  prune(): void {
    const now = this.#now();
    for (const [k, v] of this.#items) if (now - v.at > this.#ttlMs) this.#items.delete(k);
  }
}
