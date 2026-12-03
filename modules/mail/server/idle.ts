import type { ModuleContext } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import type { ImapFlow } from "imapflow";
import { errorText, imapLogin, isAuthFailure, openImap } from "./connect.ts";

// 받은편지함 IDLE 감시 (ADR 023). 계정마다 연결 하나로 INBOX를 열어 두고, 새 메일/삭제/플래그 변경이 오면
// 그 폴더 동기화를 요청한다. 끊기면 지수 백오프(5초 → 5분)로 다시 붙는다. OAuth 연결은 토큰 만료 전에
// ImapFlow가 닫으므로(sessionExpires) 새 토큰으로 다시 연결된다.

const MIN_BACKOFF = 5_000;
const MAX_BACKOFF = 5 * 60_000;
const DEBOUNCE_MS = 1_500;

interface Watch {
  account: AccountInfo;
  stopped: boolean;
  client: ImapFlow | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export class IdleWatcher {
  readonly #ctx: ModuleContext;
  readonly #onChange: (account: AccountInfo, folderPath: string) => void;
  readonly #watches = new Map<string, Watch>();

  constructor(ctx: ModuleContext, onChange: (account: AccountInfo, folderPath: string) => void) {
    this.#ctx = ctx;
    this.#onChange = onChange;
  }

  /** 감시할 계정 목록을 맞춘다 */
  update(accounts: AccountInfo[]): void {
    const ids = new Set(accounts.map((a) => a.id));
    for (const [id, w] of this.#watches) if (!ids.has(id)) this.#stop(w);
    for (const a of accounts) {
      const w = this.#watches.get(a.id);
      if (w === undefined) this.#start(a);
      else w.account = a;
    }
  }

  watching(): string[] {
    return [...this.#watches.keys()];
  }

  stopAll(): void {
    for (const w of this.#watches.values()) this.#stop(w);
  }

  #stop(w: Watch) {
    w.stopped = true;
    if (w.timer !== null) clearTimeout(w.timer);
    w.client?.close();
    this.#watches.delete(w.account.id);
  }

  #start(account: AccountInfo) {
    const w: Watch = { account, stopped: false, client: null, timer: null };
    this.#watches.set(account.id, w);
    void this.#loop(w);
  }

  async #loop(w: Watch): Promise<void> {
    let backoff = MIN_BACKOFF;
    while (!w.stopped) {
      try {
        const client = await openImap(await imapLogin(this.#ctx, w.account), { idle: true });
        if (w.stopped) {
          client.close();
          return;
        }
        w.client = client;
        const lock = await client.getMailboxLock("INBOX");
        lock.release();
        backoff = MIN_BACKOFF;
        let pending: ReturnType<typeof setTimeout> | null = null;
        const changed = () => {
          if (pending !== null) clearTimeout(pending);
          pending = setTimeout(() => {
            pending = null;
            if (!w.stopped) this.#onChange(w.account, "INBOX");
          }, DEBOUNCE_MS);
        };
        client.on("exists", changed);
        client.on("expunge", changed);
        client.on("flags", changed);
        await new Promise<void>((resolve) => client.once("close", () => resolve()));
        if (pending !== null) clearTimeout(pending);
        w.client = null;
      } catch (err) {
        w.client = null;
        if (isAuthFailure(err)) {
          // 재연결 알림은 동기화가 보낸다. 계정이 다시 연결될 때까지 길게 기다린다.
          backoff = MAX_BACKOFF;
        }
        this.#ctx.logger.debug(
          { accountId: w.account.id, err: errorText(err) },
          "idle connection failed",
        );
      }
      if (w.stopped) return;
      await new Promise<void>((resolve) => {
        w.timer = setTimeout(resolve, backoff);
        w.timer.unref?.();
      });
      backoff = Math.min(backoff * 2, MAX_BACKOFF);
    }
  }
}
