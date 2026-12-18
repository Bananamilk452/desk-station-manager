import { randomBytes } from "node:crypto";
import type { ModuleContext } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import type { ImapFlow } from "imapflow";
import { z } from "zod";
import { manifest } from "../manifest.ts";
import type { ActionInput, MailAccount, MessageDetail, MessageList } from "../shared/types.ts";
import { mailEvent } from "./automation.ts";
import { errorText, isMailAccount } from "./connect.ts";
import { uidSet } from "./ids.ts";
import { IdleWatcher } from "./idle.ts";
import {
  attachmentInfos,
  cidResolver,
  parseMessage,
  snippetFromParsed,
  type ParsedMessage,
} from "./parse.ts";
import { ImapPool } from "./pool.ts";
import { fetchRemoteImage, type ProxiedImage, type ProxyDeps } from "./proxy.ts";
import { proxyUrlFor, sanitizeHtml, verifyProxySignature } from "./sanitize.ts";
import type { FetchFn } from "./senders.ts";
import {
  decodeCursor,
  MailStore,
  sortFolders,
  toFolder,
  toSummary,
  type FolderRow,
  type MessageRow,
} from "./store.ts";
import { MAX_STORED_BYTES, MailSync, type FolderSyncResult } from "./sync.ts";

// 메일 서비스 (SPEC 7.6, T4.2~T4.6, T4.11~T4.13). 화면/작업이 부르는 동작을 모은다.

export type MailErrorCode = "not_found" | "invalid" | "conflict" | "unavailable" | "reauth";

export class MailError extends Error {
  override name = "MailError";
  readonly code: MailErrorCode;
  constructor(code: MailErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface MailServiceOptions {
  fetch?: FetchFn;
  proxy?: ProxyDeps;
  /** IDLE 감시를 켤까 (테스트에서는 끈다) */
  idle?: boolean;
}

export type MailSettings = z.infer<typeof manifest.settings.schema>;

const PROXY_KEY = "proxy-key";
const FLAG_OF = {
  seen: "\\Seen",
  unseen: "\\Seen",
  flag: "\\Flagged",
  unflag: "\\Flagged",
} as const;

export class MailService {
  readonly ctx: ModuleContext;
  readonly store: MailStore;
  readonly sync: MailSync;
  readonly pool: ImapPool;
  readonly idle: IdleWatcher;
  readonly fetch: FetchFn;
  readonly #opts: MailServiceOptions;
  readonly #running = new Map<string, Promise<FolderSyncResult[]>>();
  #proxyKey: Buffer | null = null;

  constructor(ctx: ModuleContext, opts: MailServiceOptions = {}) {
    this.ctx = ctx;
    this.#opts = opts;
    this.store = new MailStore(ctx.db, ctx.paths.data);
    // T5.7: 바뀐 메시지를 검색 인덱스에 알린다 (실제 색인은 gateway 작업 큐)
    this.store.onChange = (ids) => {
      void ctx.search.changed("mail", ids).catch(() => undefined);
    };
    this.store.onRemove = (ids) => {
      void ctx.resources.removed(ids.map((id) => ({ kind: "mail" as const, id })));
    };
    this.sync = new MailSync(ctx, this.store);
    this.pool = new ImapPool(ctx);
    this.fetch = opts.fetch ?? ((i, init) => fetch(i, init));
    this.idle = new IdleWatcher(ctx, (account, folderPath) => {
      void this.syncOne(account, folderPath).catch((err: unknown) =>
        ctx.logger.warn({ accountId: account.id, err: errorText(err) }, "idle sync failed"),
      );
    });
  }

  async settings(): Promise<MailSettings> {
    const parsed = manifest.settings.schema.safeParse(await this.ctx.getSettings());
    return parsed.success ? parsed.data : manifest.settings.schema.parse({});
  }

  async mailAccounts(): Promise<AccountInfo[]> {
    return (await this.ctx.accounts.list()).filter(isMailAccount);
  }

  async account(id: string): Promise<AccountInfo> {
    const a = await this.ctx.accounts.get(id);
    if (a === null) throw new MailError("not_found", "계정을 찾을 수 없습니다");
    return a;
  }

  // ── 동기화 (T4.3, T4.12, T4.13) ──

  /** 같은 계정의 동기화는 하나만 돈다. 진행 중이면 그 결과를 기다린다. */
  async syncOne(account: AccountInfo, folderPath?: string): Promise<FolderSyncResult[]> {
    const key = `${account.id}:${folderPath ?? "*"}`;
    const running = this.#running.get(key) ?? this.#running.get(`${account.id}:*`);
    if (running !== undefined) return running;
    const p = (async () => {
      const settings = await this.settings();
      const { folders } = await this.sync.syncAccount(account, {
        initialMessages: settings.initialMessages,
        ...(folderPath === undefined ? {} : { folderPath }),
      });
      await this.#notifyNew(account, folders, settings.notifyNew);
      this.#emitNew(account, folders);
      this.ctx.publish("changed", { accountId: account.id });
      return folders;
    })().finally(() => this.#running.delete(key));
    this.#running.set(key, p);
    return p;
  }

  async syncAll(): Promise<{ accounts: number; errors: string[] }> {
    const accounts = await this.mailAccounts();
    const errors: string[] = [];
    for (const a of accounts) {
      if (a.status === "reauth") continue;
      try {
        await this.syncOne(a);
      } catch (err) {
        errors.push(`${a.label}: ${errorText(err)}`);
        this.ctx.logger.warn({ accountId: a.id, err: errorText(err) }, "mail sync failed");
      }
    }
    const removedAccounts = await this.store
      .removeAccountDirs([...accounts.map((a) => a.id), "drafts"])
      .catch(() => 0);
    // 계정이 지워지면 메시지는 FK로 함께 지워진다. 검색 인덱스에서도 정리한다
    if (removedAccounts > 0) await this.ctx.search.resync("mail").catch(() => undefined);
    await this.refreshIdle(accounts);
    return { accounts: accounts.length, errors };
  }

  async refreshIdle(accounts?: AccountInfo[]): Promise<void> {
    if (this.#opts.idle === false) return;
    const list = accounts ?? (await this.mailAccounts());
    const enabled = (await this.settings()).idle;
    this.idle.update(enabled ? list.filter((a) => a.status !== "reauth") : []);
  }

  /** 자동화 "새 메일" 트리거 (SDK v9). 첫 동기화는 빼고, 한 번에 너무 많으면 최근 것만 */
  #emitNew(account: AccountInfo, folders: FolderSyncResult[]) {
    const fresh = folders
      .filter((f) => !f.initial)
      .flatMap((f) => f.inserted.map((m) => ({ m, f })))
      .toSorted((a, b) => b.m.date.getTime() - a.m.date.getTime())
      .slice(0, 50);
    for (const { m, f } of fresh)
      this.ctx.automation.emit(
        "mail.new",
        mailEvent({
          id: m.id,
          accountId: account.id,
          accountLabel: account.label,
          folderPath: f.folder.path,
          inbox: f.folder.specialUse === "inbox",
          subject: m.subject,
          from: m.from,
          to: m.to,
          date: m.date,
          snippet: m.snippet,
        }),
      );
  }

  /** T4.13: 받은편지함에 새로 온 읽지 않은 메일 (첫 동기화 제외) */
  async #notifyNew(account: AccountInfo, folders: FolderSyncResult[], enabled: boolean) {
    if (!enabled) return;
    const fresh = folders
      .filter((f) => f.folder.specialUse === "inbox" && !f.initial)
      .flatMap((f) => f.inserted)
      .filter((m) => !m.seen)
      .toSorted((a, b) => b.date.getTime() - a.date.getTime());
    const first = fresh[0];
    if (first === undefined) return;
    const sender = first.from[0];
    const who = sender === undefined ? "(보낸 사람 없음)" : sender.name || sender.address;
    await this.ctx
      .notify({
        category: "mail.new",
        title:
          fresh.length === 1 ? `새 메일: ${who}` : `새 메일 ${fresh.length}통 (${account.label})`,
        body: `${first.subject || "(제목 없음)"}${first.snippet === null ? "" : ` — ${first.snippet.slice(0, 120)}`}`,
        link: `/app/mail?message=${first.id}`,
        severity: "info",
        tag: `mail.new:${account.id}`,
      })
      .catch((err: unknown) => this.ctx.logger.warn({ err: errorText(err) }, "mail notify failed"));
  }

  // ── 조회 (T4.6, T4.12) ──

  async overview(): Promise<{ accounts: MailAccount[]; connected: number }> {
    const all = await this.ctx.accounts.list();
    const accounts = all.filter(isMailAccount);
    const folders = await this.store.folders(accounts.map((a) => a.id));
    return {
      connected: all.length,
      accounts: accounts.map((a) => ({
        id: a.id,
        kind: a.kind === "google" || a.kind === "microsoft" ? a.kind : "imap",
        label: a.label,
        identity: a.identity,
        status: a.status,
        lastError: a.lastError,
        folders: sortFolders(folders.filter((f) => f.accountId === a.id)).map(toFolder),
      })),
    };
  }

  async list(q: {
    view?: "unified" | undefined;
    folderId?: string | undefined;
    accountId?: string | undefined;
    cursor?: string | undefined;
    limit: number;
    unread?: boolean | undefined;
    flagged?: boolean | undefined;
    q?: string | undefined;
    /** 통합 보기의 폴더 종류 (T15.14). 기본 받은편지함, all은 휴지통/스팸/임시보관함 제외 전부 */
    folderKind?: "inbox" | "sent" | "archive" | "all" | undefined;
    from?: string | undefined;
    since?: Date | undefined;
    until?: Date | undefined;
  }): Promise<MessageList> {
    let folderIds: string[];
    if (q.folderId !== undefined) {
      const f = await this.store.folder(q.folderId);
      if (f === null) throw new MailError("not_found", "폴더를 찾을 수 없습니다");
      folderIds = [f.id];
    } else {
      // 통합 받은편지함 (계정을 고르면 그 계정의 받은편지함)
      const accounts = await this.mailAccounts();
      const ids = accounts
        .map((a) => a.id)
        .filter((id) => q.accountId === undefined || id === q.accountId);
      const kind = q.folderKind ?? "inbox";
      folderIds = (await this.store.folders(ids))
        .filter((f) =>
          kind === "all"
            ? !["trash", "junk", "drafts"].includes(f.specialUse ?? "")
            : f.specialUse === kind,
        )
        .map((f) => f.id);
    }
    const cursor = q.cursor === undefined ? null : decodeCursor(q.cursor);
    const res = await this.store.list({
      folderIds,
      limit: q.limit,
      cursor,
      ...(q.unread === undefined ? {} : { unread: q.unread }),
      ...(q.flagged === undefined ? {} : { flagged: q.flagged }),
      ...(q.q === undefined ? {} : { q: q.q }),
      ...(q.from === undefined ? {} : { from: q.from }),
      ...(q.since === undefined ? {} : { since: q.since }),
      ...(q.until === undefined ? {} : { until: q.until }),
    });
    return { items: res.items.map(toSummary), next: res.next };
  }

  async #row(id: string): Promise<{ row: MessageRow; folder: FolderRow; account: AccountInfo }> {
    const row = await this.store.message(id);
    if (row === null) throw new MailError("not_found", "메일을 찾을 수 없습니다");
    const folder = await this.store.folder(row.folderId);
    if (folder === null) throw new MailError("not_found", "폴더를 찾을 수 없습니다");
    return { row, folder, account: await this.account(row.accountId) };
  }

  /** 원문. 없으면 서버에서 받아 저장한다 (25MB 초과는 저장하지 않는다) */
  async source(id: string): Promise<{ row: MessageRow; source: Buffer; account: AccountInfo }> {
    const { row, folder, account } = await this.#row(id);
    const cached = await this.store.readRaw(account.id, row.id);
    if (cached !== null) return { row, source: cached, account };
    let source: Buffer | null = null;
    try {
      source = await this.pool.with(account, async (client) => {
        const lock = await client.getMailboxLock(folder.path);
        try {
          const m = await client.fetchOne(
            String(row.uid),
            { uid: true, source: true },
            { uid: true },
          );
          return m === false ? null : (m.source ?? null);
        } finally {
          lock.release();
        }
      });
    } catch (err) {
      throw new MailError("unavailable", `메일 서버에서 원문을 받지 못했습니다: ${errorText(err)}`);
    }
    if (source === null)
      throw new MailError("not_found", "서버에서 메일이 지워졌습니다. 새로 고침하세요.");
    if (source.length <= MAX_STORED_BYTES) {
      await this.store.writeRaw(account.id, row.id, source);
      await this.store.patchMessages([row.id], { stored: true });
    }
    return { row, source, account };
  }

  async parsed(
    id: string,
  ): Promise<{ row: MessageRow; parsed: ParsedMessage; account: AccountInfo }> {
    const { row, source, account } = await this.source(id);
    const parsed = await parseMessage(source);
    if (row.snippet === null) {
      const snippet = snippetFromParsed(parsed);
      await this.store.patchMessages([row.id], { snippet });
      row.snippet = snippet;
    }
    return { row, parsed, account };
  }

  async proxyKey(): Promise<Buffer> {
    if (this.#proxyKey !== null) return this.#proxyKey;
    let hex = await this.ctx.kv.get(PROXY_KEY, z.string().regex(/^[0-9a-f]{64}$/));
    if (hex === null) {
      hex = randomBytes(32).toString("hex");
      await this.ctx.kv.set(PROXY_KEY, hex);
    }
    this.#proxyKey = Buffer.from(hex, "hex");
    return this.#proxyKey;
  }

  /** T4.5/T4.6: 정화한 본문과 첨부 목록 */
  async detail(id: string, allowRemote: boolean): Promise<MessageDetail> {
    const { row, parsed } = await this.parsed(id);
    const key = await this.proxyKey();
    const clean = sanitizeHtml(parsed.rawHtml, {
      mode: "view",
      allowRemote,
      proxy: (u) => proxyUrlFor(u, key),
      cid: cidResolver(parsed),
    });
    return {
      ...toSummary(row),
      cc: row.cc,
      replyTo: row.replyTo,
      messageId: row.messageId,
      html: clean.html,
      blockedRemote: clean.blockedRemote,
      remoteAllowed: allowRemote,
      attachments: attachmentInfos(parsed),
    };
  }

  async attachment(id: string, index: number) {
    const { parsed } = await this.parsed(id);
    const a = parsed.attachments[index];
    const info = attachmentInfos(parsed)[index];
    if (a === undefined || info === undefined)
      throw new MailError("not_found", "첨부를 찾을 수 없습니다");
    return { filename: info.filename, contentType: info.contentType, content: a.content };
  }

  async proxyImage(url: string, sig: string): Promise<ProxiedImage> {
    if (!verifyProxySignature(url, sig, await this.proxyKey()))
      throw new MailError("invalid", "서명이 올바르지 않습니다");
    return fetchRemoteImage(url, this.#opts.proxy);
  }

  // ── 상태 변경 (T4.11, Q4: 원본 서버 먼저) ──

  async act(input: ActionInput): Promise<{ changed: number }> {
    const rows = await this.store.messages(input.ids);
    if (rows.length !== new Set(input.ids).size)
      throw new MailError("not_found", "일부 메일을 찾을 수 없습니다. 새로 고침하세요.");
    const groups = new Map<string, MessageRow[]>();
    for (const r of rows) groups.set(r.folderId, [...(groups.get(r.folderId) ?? []), r]);
    const touched = new Set<string>();
    const accounts = new Set<string>();
    for (const [folderId, list] of groups) {
      const folder = await this.store.folder(folderId);
      if (folder === null) throw new MailError("not_found", "폴더를 찾을 수 없습니다");
      const account = await this.account(folder.accountId);
      touched.add(folder.id);
      accounts.add(account.id);
      await this.#actOnFolder(input, folder, account, list, touched);
    }
    for (const f of touched) await this.store.recount(f);
    for (const a of accounts) this.ctx.publish("changed", { accountId: a });
    if (input.action === "move" || input.action === "trash" || input.action === "delete")
      await this.ctx.audit({ action: `message.${input.action}`, meta: { count: rows.length } });
    return { changed: rows.length };
  }

  async #actOnFolder(
    input: ActionInput,
    folder: FolderRow,
    account: AccountInfo,
    list: MessageRow[],
    touched: Set<string>,
  ): Promise<void> {
    const uids = uidSet(list.map((r) => r.uid));
    const action = input.action;
    const server = async <T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> => {
      try {
        return await this.pool.with(account, async (client) => {
          const lock = await client.getMailboxLock(folder.path);
          try {
            return await fn(client);
          } finally {
            lock.release();
          }
        });
      } catch (err) {
        if (err instanceof MailError) throw err;
        throw new MailError("unavailable", `메일 서버에 반영하지 못했습니다: ${errorText(err)}`);
      }
    };

    if (action === "seen" || action === "unseen" || action === "flag" || action === "unflag") {
      const flag = FLAG_OF[action];
      const add = action === "seen" || action === "flag";
      await server(async (c) => {
        const ok = add
          ? await c.messageFlagsAdd(uids, [flag], { uid: true })
          : await c.messageFlagsRemove(uids, [flag], { uid: true });
        if (!ok) throw new MailError("unavailable", "메일 서버가 플래그 변경을 거절했습니다");
      });
      for (const r of list) {
        const next = add ? [...new Set([...r.flags, flag])] : r.flags.filter((f) => f !== flag);
        await this.store.setFlags(r.id, next);
      }
      return;
    }

    if (action === "delete") {
      await server(async (c) => {
        const ok = await c.messageDelete(uids, { uid: true });
        if (!ok) throw new MailError("unavailable", "메일 서버가 삭제를 거절했습니다");
      });
      await this.store.deleteMessages(list.map((r) => ({ id: r.id, accountId: r.accountId })));
      return;
    }

    let target: FolderRow | null;
    if (action === "trash") {
      if (folder.specialUse === "trash")
        throw new MailError("invalid", "휴지통에 있는 메일은 영구 삭제로 지웁니다");
      target = await this.store.folderBySpecial(account.id, "trash");
      if (target === null)
        throw new MailError("conflict", "이 계정에는 휴지통 폴더가 없습니다. 영구 삭제를 쓰세요.");
    } else {
      target = input.folderId === undefined ? null : await this.store.folder(input.folderId);
      if (target === null) throw new MailError("not_found", "이동할 폴더를 찾을 수 없습니다");
      if (target.accountId !== account.id)
        throw new MailError("invalid", "다른 계정의 폴더로는 옮길 수 없습니다");
      if (target.id === folder.id) return;
    }
    const dest = target;
    const res = await server(async (c) => {
      const r = await c.messageMove(uids, dest.path, { uid: true });
      if (r === false) throw new MailError("unavailable", "메일 서버가 이동을 거절했습니다");
      return r;
    });
    touched.add(dest.id);
    const map = res.uidMap;
    const lost: MessageRow[] = [];
    for (const r of list) {
      const next = map?.get(r.uid);
      if (next === undefined) lost.push(r);
      else await this.store.patchMessages([r.id], { folderId: dest.id, uid: next });
    }
    // UIDPLUS가 없어 새 UID를 모르면 지우고 다음 동기화가 대상 폴더에서 다시 받는다
    await this.store.deleteMessages(lost.map((r) => ({ id: r.id, accountId: r.accountId })));
  }

  async stop(): Promise<void> {
    this.idle.stopAll();
    await this.pool.closeAll();
  }
}

export { errorText };
