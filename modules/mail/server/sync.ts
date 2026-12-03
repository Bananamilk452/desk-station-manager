import type { ModuleContext } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import type { FetchMessageObject, ImapFlow, MessageStructureObject } from "imapflow";
import { errorText, imapLogin, isAuthFailure, openImap } from "./connect.ts";
import {
  checkUid,
  cleanAddresses,
  folderName,
  normalizeMailboxPath,
  normalizeMessageId,
  parseReferences,
  specialUseOf,
  uidSet,
} from "./ids.ts";
import { parseMessage, snippetFromParsed } from "./parse.ts";
import type { FolderRow, MailStore, MessageRow, NewMessage } from "./store.ts";

// 동기화 (T4.3, ADR 023). 원본 서버가 기준이다: 폴더 목록 → UIDVALIDITY → 새 메일 → 플래그/삭제 반영.

export const MAX_STORED_BYTES = 25 * 1024 * 1024;
const PREFETCH_BYTES = 512 * 1024;
const PREFETCH_COUNT = 20;
const FLAG = /^\\?[A-Za-z0-9$_.\-[\]]{1,64}$/;

export interface FolderSyncResult {
  folder: FolderRow;
  inserted: MessageRow[];
  initial: boolean;
}

export interface AccountSyncResult {
  accountId: string;
  folders: number;
  inserted: number;
  errors: string[];
}

function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (node === undefined) return false;
  if (node.childNodes !== undefined) return node.childNodes.some(hasAttachment);
  const disp = (node.disposition ?? "").toLowerCase();
  if (disp === "attachment") return true;
  const named =
    node.dispositionParameters?.["filename"] !== undefined ||
    node.parameters?.["name"] !== undefined;
  return named && disp !== "inline" && !node.type.toLowerCase().startsWith("text/");
}

function referencesFrom(headers: Buffer | undefined): string[] {
  if (headers === undefined) return [];
  const text = headers.toString("utf8").replace(/\r?\n[ \t]+/g, " ");
  const m = /^references:(.*)$/im.exec(text);
  return m?.[1] === undefined ? [] : parseReferences(m[1]);
}

function toDate(v: Date | string | undefined): Date | null {
  if (v === undefined) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function flagList(flags: Set<string> | undefined): string[] {
  return [...(flags ?? [])].filter((f) => FLAG.test(f)).slice(0, 50);
}

export function toNewMessage(
  accountId: string,
  folderId: string,
  m: FetchMessageObject,
): NewMessage {
  const env = m.envelope;
  const flags = flagList(m.flags);
  const date = toDate(env?.date) ?? toDate(m.internalDate) ?? new Date();
  return {
    accountId,
    folderId,
    uid: checkUid(m.uid),
    messageId: normalizeMessageId(env?.messageId),
    inReplyTo: normalizeMessageId(env?.inReplyTo),
    references: referencesFrom(m.headers),
    subject: (env?.subject ?? "").replace(/[\r\n]+/g, " ").slice(0, 1000),
    from: cleanAddresses(env?.from),
    to: cleanAddresses(env?.to),
    cc: cleanAddresses(env?.cc),
    replyTo: cleanAddresses(env?.replyTo),
    date,
    size: Math.min(m.size ?? 0, 2_000_000_000),
    flags,
    seen: flags.includes("\\Seen"),
    flagged: flags.includes("\\Flagged"),
    answered: flags.includes("\\Answered"),
    hasAttachments: hasAttachment(m.bodyStructure),
  };
}

const sameFlags = (a: string[], b: string[]) =>
  a.length === b.length && a.toSorted().join(" ") === b.toSorted().join(" ");

export class MailSync {
  readonly #ctx: ModuleContext;
  readonly #store: MailStore;

  constructor(ctx: ModuleContext, store: MailStore) {
    this.#ctx = ctx;
    this.#store = store;
  }

  /** 폴더 목록을 서버에 맞춘다. 선택할 수 없는 폴더와 Gmail 전체보관함/별표는 빼고 */
  async syncFolderList(client: ImapFlow, account: AccountInfo): Promise<FolderRow[]> {
    const list = await client.list();
    const keep: string[] = [];
    for (const l of list) {
      const flags = [...l.flags].map((f) => f.toLowerCase());
      if (flags.includes("\\noselect") || flags.includes("\\nonexistent")) continue;
      let p: string;
      try {
        p = normalizeMailboxPath(l.path);
      } catch {
        continue;
      }
      const special = specialUseOf(l.specialUse, p);
      if (special === "all" || special === "flagged") continue;
      const delimiter = typeof l.delimiter === "string" && l.delimiter !== "" ? l.delimiter : null;
      await this.#store.upsertFolder({
        accountId: account.id,
        path: p,
        name: folderName(p, delimiter),
        delimiter,
        specialUse: special,
      });
      keep.push(p);
    }
    const stored = await this.#store.folders([account.id]);
    for (const f of stored) if (!keep.includes(f.path)) await this.#store.deleteFolder(f);
    return this.#store.folders([account.id]);
  }

  async syncFolder(
    client: ImapFlow,
    account: AccountInfo,
    folder: FolderRow,
    initialMessages: number,
  ): Promise<FolderSyncResult> {
    const lock = await client.getMailboxLock(folder.path);
    try {
      const mb = client.mailbox;
      if (mb === false) throw new Error("메일함을 열지 못했습니다");
      const uidValidity = Number(mb.uidValidity);
      let f = folder;
      if (f.uidValidity !== null && f.uidValidity !== uidValidity) {
        this.#ctx.logger.info({ folderId: f.id }, "UIDVALIDITY changed, resetting folder");
        await this.#store.resetFolder(f, uidValidity);
        f = { ...f, uidValidity, lastUid: 0, minUid: 0, highestModseq: null };
      }
      const initial = f.lastUid === 0;
      const query = {
        uid: true,
        flags: true,
        envelope: true,
        size: true,
        internalDate: true,
        bodyStructure: true,
        headers: ["references"],
      };
      const fetched: FetchMessageObject[] = [];
      if (mb.exists > 0) {
        if (initial) {
          const start = Math.max(1, mb.exists - initialMessages + 1);
          for await (const m of client.fetch(`${start}:*`, query)) fetched.push(m);
        } else {
          for await (const m of client.fetch(`${f.lastUid + 1}:*`, query, { uid: true }))
            if (m.uid > f.lastUid) fetched.push(m);
        }
      }
      const rows: NewMessage[] = [];
      for (const m of fetched) {
        try {
          rows.push(toNewMessage(account.id, f.id, m));
        } catch (err) {
          this.#ctx.logger.warn({ err: errorText(err) }, "skipping malformed message");
        }
      }
      const inserted = await this.#store.insertMessages(rows);
      const uids = rows.map((r) => r.uid);
      const lastUid = Math.max(f.lastUid, ...uids, 0);
      const minUid = initial ? (uids.length === 0 ? 0 : Math.min(...uids)) : f.minUid;

      if (!initial && f.lastUid > 0) await this.#reconcile(client, f);

      await this.#store.updateFolder(f.id, {
        uidValidity,
        lastUid,
        minUid,
        highestModseq: mb.highestModseq === undefined ? null : mb.highestModseq.toString(),
        syncedAt: new Date(),
        lastError: null,
      });
      await this.#store.recount(f.id);
      await this.#prefetch(client, account, inserted);
      return { folder: f, inserted, initial };
    } finally {
      lock.release();
    }
  }

  /** 이미 받은 범위의 플래그 변경과 서버에서 지워진 메일을 반영한다 (Q4: 서버가 기준) */
  async #reconcile(client: ImapFlow, f: FolderRow): Promise<void> {
    const known = await this.#store.uidsInRange(f.id);
    if (known.length === 0) return;
    const byUid = new Map(known.map((k) => [k.uid, k]));
    const range = `${Math.max(1, f.minUid)}:${f.lastUid}`;
    const condstore = client.enabled.has("CONDSTORE") && f.highestModseq !== null;
    const opts = condstore
      ? { uid: true, changedSince: BigInt(f.highestModseq ?? "0") }
      : { uid: true };
    const changed: Array<{ uid: number; flags: string[] }> = [];
    for await (const m of client.fetch(range, { uid: true, flags: true }, opts))
      changed.push({ uid: m.uid, flags: flagList(m.flags) });
    for (const c of changed) {
      const k = byUid.get(c.uid);
      if (k !== undefined && !sameFlags(k.flags, c.flags))
        await this.#store.setFlags(k.id, c.flags);
    }
    const present = await client.search({ uid: range }, { uid: true });
    if (!Array.isArray(present)) return;
    const set = new Set(present);
    const gone = known.filter((k) => k.uid >= f.minUid && k.uid <= f.lastUid && !set.has(k.uid));
    await this.#store.deleteMessages(gone.map((g) => ({ id: g.id, accountId: f.accountId })));
  }

  /** 새 메일 중 최신 몇 통은 원문을 미리 받아 미리보기를 만든다 */
  async #prefetch(client: ImapFlow, account: AccountInfo, inserted: MessageRow[]): Promise<void> {
    const picks = inserted
      .filter((r) => r.size <= PREFETCH_BYTES)
      .toSorted((a, b) => b.date.getTime() - a.date.getTime())
      .slice(0, PREFETCH_COUNT);
    if (picks.length === 0) return;
    const byUid = new Map(picks.map((r) => [r.uid, r]));
    const sources: Array<{ row: MessageRow; source: Buffer }> = [];
    for await (const m of client.fetch(
      uidSet(picks.map((r) => r.uid)),
      { uid: true, source: true },
      { uid: true },
    )) {
      const row = byUid.get(m.uid);
      if (row !== undefined && m.source !== undefined) sources.push({ row, source: m.source });
    }
    for (const { row, source } of sources) {
      try {
        await this.#store.writeRaw(account.id, row.id, source);
        const parsed = await parseMessage(source);
        await this.#store.patchMessages([row.id], {
          stored: true,
          snippet: snippetFromParsed(parsed),
        });
        row.snippet = snippetFromParsed(parsed);
        row.stored = true;
      } catch (err) {
        this.#ctx.logger.warn({ err: errorText(err) }, "prefetch failed");
      }
    }
  }

  /**
   * 계정 하나를 동기화한다. folderPath가 있으면 그 폴더만 (IDLE 신호), 없으면 폴더 목록부터 전부.
   * 인증이 거절되면 OAuth 계정은 재연결 알림을 보낸다.
   */
  async syncAccount(
    account: AccountInfo,
    opts: { folderPath?: string; initialMessages: number },
  ): Promise<{ result: AccountSyncResult; folders: FolderSyncResult[] }> {
    const result: AccountSyncResult = {
      accountId: account.id,
      folders: 0,
      inserted: 0,
      errors: [],
    };
    let client: ImapFlow;
    try {
      client = await openImap(await imapLogin(this.#ctx, account));
    } catch (err) {
      if (isAuthFailure(err) && (account.kind === "google" || account.kind === "microsoft"))
        await this.#ctx.accounts.reportAuthFailure(account.id, "메일 서버가 로그인을 거절했습니다");
      throw err;
    }
    const out: FolderSyncResult[] = [];
    try {
      const all =
        opts.folderPath === undefined
          ? await this.syncFolderList(client, account)
          : await this.#store.folders([account.id]);
      const targets = all
        .filter((f) => opts.folderPath === undefined || f.path === opts.folderPath)
        .toSorted((a, b) => (a.specialUse === "inbox" ? -1 : b.specialUse === "inbox" ? 1 : 0));
      for (const f of targets) {
        try {
          const r = await this.syncFolder(client, account, f, opts.initialMessages);
          out.push(r);
          result.folders++;
          result.inserted += r.inserted.length;
        } catch (err) {
          const msg = errorText(err);
          result.errors.push(`${f.path}: ${msg}`);
          await this.#store.updateFolder(f.id, { lastError: msg });
          if (!client.usable) break;
        }
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
    return { result, folders: out };
  }
}
