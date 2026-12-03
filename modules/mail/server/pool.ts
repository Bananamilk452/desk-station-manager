import type { ModuleContext } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import type { ImapFlow } from "imapflow";
import { imapLogin, isAuthFailure, openImap } from "./connect.ts";

// 화면 조작(읽음/이동/원문 받기)용 IMAP 연결. 계정마다 하나를 열어 두고 작업을 차례로 처리하며,
// 1분 동안 쓰지 않으면 닫는다. 동기화와 IDLE은 각자 연결을 따로 쓴다 (긴 동기화가 조작을 막지 않게).

interface Entry {
  client: ImapFlow | null;
  queue: Promise<unknown>;
  timer: ReturnType<typeof setTimeout> | null;
}

export class ImapPool {
  readonly #ctx: ModuleContext;
  readonly #idleMs: number;
  readonly #entries = new Map<string, Entry>();

  constructor(ctx: ModuleContext, idleMs = 60_000) {
    this.#ctx = ctx;
    this.#idleMs = idleMs;
  }

  with<T>(account: AccountInfo, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    let e = this.#entries.get(account.id);
    if (e === undefined) {
      e = { client: null, queue: Promise.resolve(), timer: null };
      this.#entries.set(account.id, e);
    }
    const entry = e;
    const run = entry.queue.then(async () => {
      if (entry.timer !== null) clearTimeout(entry.timer);
      if (entry.client === null || !entry.client.usable) {
        entry.client?.close();
        entry.client = null;
        try {
          entry.client = await openImap(await imapLogin(this.#ctx, account));
        } catch (err) {
          if (isAuthFailure(err) && (account.kind === "google" || account.kind === "microsoft"))
            await this.#ctx.accounts.reportAuthFailure(
              account.id,
              "메일 서버가 로그인을 거절했습니다",
            );
          throw err;
        }
      }
      const client = entry.client;
      try {
        return await fn(client);
      } catch (err) {
        if (!client.usable) entry.client = null;
        throw err;
      } finally {
        entry.timer = setTimeout(() => {
          void this.#close(account.id);
        }, this.#idleMs);
        entry.timer.unref?.();
      }
    });
    entry.queue = run.catch(() => undefined);
    return run;
  }

  async #close(accountId: string): Promise<void> {
    const e = this.#entries.get(accountId);
    if (e === undefined) return;
    this.#entries.delete(accountId);
    if (e.timer !== null) clearTimeout(e.timer);
    const c = e.client;
    e.client = null;
    if (c !== null) await c.logout().catch(() => c.close());
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.#entries.keys()].map((id) => this.#close(id)));
  }
}
