import { randomToken } from "../auth/tokens.ts";

// SSE 연결과 탭 활성 상태(presence). 알림 채널 정책(T1.57)이 "활성 탭이 있는가"를 여기서 판단한다.

export interface BusEvent {
  event: string;
  data: unknown;
}

interface Connection {
  id: string;
  sessionId: string;
  active: boolean;
  send: (e: BusEvent) => void;
}

export class NotificationBus {
  readonly #conns = new Map<string, Connection>();

  connect(sessionId: string, send: (e: BusEvent) => void, active = true): string {
    const id = randomToken(12);
    this.#conns.set(id, { id, sessionId, active, send });
    return id;
  }

  disconnect(id: string): void {
    this.#conns.delete(id);
  }

  /** 같은 세션의 연결만 상태를 바꿀 수 있다 */
  setActive(id: string, sessionId: string, active: boolean): boolean {
    const c = this.#conns.get(id);
    if (c === undefined || c.sessionId !== sessionId) return false;
    c.active = active;
    return true;
  }

  hasActiveClient(): boolean {
    for (const c of this.#conns.values()) if (c.active) return true;
    return false;
  }

  broadcast(e: BusEvent): void {
    for (const c of this.#conns.values()) {
      try {
        c.send(e);
      } catch {
        this.#conns.delete(c.id);
      }
    }
  }

  /** 세션이 폐기되면 그 세션의 스트림을 끊는다 */
  dropSession(sessionId: string): void {
    for (const c of this.#conns.values()) {
      if (c.sessionId === sessionId) {
        try {
          c.send({ event: "logout", data: {} });
        } catch {
          // 이미 끊김
        }
        this.#conns.delete(c.id);
      }
    }
  }

  size(): number {
    return this.#conns.size;
  }
}
