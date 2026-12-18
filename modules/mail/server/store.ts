import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  mailFolders,
  mailMessages,
  or,
  sql,
  type ModuleDatabase,
} from "@desk/db/mail";
import {
  SPECIAL_USES,
  type Folder,
  type MessageSummary,
  type SpecialUse,
} from "../shared/types.ts";

// 메일 메타 저장 (mail_* 테이블, ADR 023)과 원문 파일(mail 볼륨).

export type FolderRow = typeof mailFolders.$inferSelect;
export type MessageRow = typeof mailMessages.$inferSelect;
export type NewMessage = typeof mailMessages.$inferInsert;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** ilike 부분 일치 패턴 (`\`, `%`, `_`는 글자 그대로) */
const likePattern = (s: string) => `%${s.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

export function isSpecialUse(v: string | null): v is SpecialUse {
  return v !== null && (SPECIAL_USES as readonly string[]).includes(v);
}

export function toFolder(r: FolderRow): Folder {
  return {
    id: r.id,
    accountId: r.accountId,
    path: r.path,
    name: r.name,
    delimiter: r.delimiter,
    specialUse: isSpecialUse(r.specialUse) ? r.specialUse : null,
    unread: r.unread,
    total: r.total,
    syncedAt: r.syncedAt?.toISOString() ?? null,
    lastError: r.lastError,
  };
}

export function toSummary(r: MessageRow): MessageSummary {
  return {
    id: r.id,
    accountId: r.accountId,
    folderId: r.folderId,
    subject: r.subject,
    from: r.from,
    to: r.to,
    date: r.date.toISOString(),
    seen: r.seen,
    flagged: r.flagged,
    answered: r.answered,
    hasAttachments: r.hasAttachments,
    snippet: r.snippet,
  };
}

const FOLDER_ORDER: Record<string, number> = {
  inbox: 0,
  drafts: 1,
  sent: 2,
  archive: 3,
  junk: 4,
  trash: 5,
};

export function sortFolders<T extends { specialUse: string | null; path: string }>(list: T[]): T[] {
  return list.toSorted((a, b) => {
    const oa = FOLDER_ORDER[a.specialUse ?? ""] ?? 10;
    const ob = FOLDER_ORDER[b.specialUse ?? ""] ?? 10;
    return oa === ob ? a.path.localeCompare(b.path) : oa - ob;
  });
}

/** 목록 커서: `<ISO 날짜>|<id>` */
export function encodeCursor(r: { date: Date; id: string }): string {
  return Buffer.from(`${r.date.toISOString()}|${r.id}`).toString("base64url");
}

export function decodeCursor(c: string): { date: Date; id: string } | null {
  const [iso, id] = Buffer.from(c, "base64url").toString("utf8").split("|");
  if (iso === undefined || id === undefined || !UUID.test(id)) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : { date: new Date(t), id };
}

export class MailStore {
  readonly db: ModuleDatabase;
  readonly root: string;
  /** 메시지가 생기거나 바뀌거나(이동, 원문 저장) 지워졌을 때 (검색 인덱스 알림, T5.7) */
  onChange: (ids: string[]) => void = () => undefined;
  /** 메시지가 지워졌을 때 (AI 액션 캐시 등 파생 데이터 정리, T10.17) */
  onRemove: (ids: string[]) => void = () => undefined;

  constructor(db: ModuleDatabase, dataDir: string) {
    this.db = db;
    this.root = path.join(dataDir, "mail");
  }

  // ── 폴더 ──

  async folders(accountIds?: string[]): Promise<FolderRow[]> {
    if (accountIds !== undefined && accountIds.length === 0) return [];
    return this.db
      .select()
      .from(mailFolders)
      .where(accountIds === undefined ? undefined : inArray(mailFolders.accountId, accountIds))
      .orderBy(asc(mailFolders.path));
  }

  async folder(id: string): Promise<FolderRow | null> {
    if (!UUID.test(id)) return null;
    const [r] = await this.db.select().from(mailFolders).where(eq(mailFolders.id, id));
    return r ?? null;
  }

  async folderBySpecial(accountId: string, special: SpecialUse): Promise<FolderRow | null> {
    const [r] = await this.db
      .select()
      .from(mailFolders)
      .where(and(eq(mailFolders.accountId, accountId), eq(mailFolders.specialUse, special)));
    return r ?? null;
  }

  async upsertFolder(row: {
    accountId: string;
    path: string;
    name: string;
    delimiter: string | null;
    specialUse: SpecialUse | null;
  }): Promise<FolderRow> {
    const [r] = await this.db
      .insert(mailFolders)
      .values(row)
      .onConflictDoUpdate({
        target: [mailFolders.accountId, mailFolders.path],
        set: { name: row.name, delimiter: row.delimiter, specialUse: row.specialUse },
      })
      .returning();
    if (r === undefined) throw new Error("폴더를 저장하지 못했습니다");
    return r;
  }

  async updateFolder(id: string, patch: Partial<typeof mailFolders.$inferInsert>): Promise<void> {
    await this.db.update(mailFolders).set(patch).where(eq(mailFolders.id, id));
  }

  async deleteFolder(f: FolderRow): Promise<void> {
    const ids = await this.db
      .select({ id: mailMessages.id })
      .from(mailMessages)
      .where(eq(mailMessages.folderId, f.id));
    await this.removeRaw(
      f.accountId,
      ids.map((r) => r.id),
    );
    await this.db.delete(mailFolders).where(eq(mailFolders.id, f.id));
    this.onChange(ids.map((r) => r.id));
    this.onRemove(ids.map((r) => r.id));
  }

  /** UIDVALIDITY가 바뀌었을 때: 폴더의 메시지를 모두 버린다 */
  async resetFolder(f: FolderRow, uidValidity: number): Promise<void> {
    const ids = await this.db
      .select({ id: mailMessages.id })
      .from(mailMessages)
      .where(eq(mailMessages.folderId, f.id));
    await this.removeRaw(
      f.accountId,
      ids.map((r) => r.id),
    );
    await this.db.delete(mailMessages).where(eq(mailMessages.folderId, f.id));
    await this.updateFolder(f.id, { uidValidity, lastUid: 0, minUid: 0, highestModseq: null });
    this.onChange(ids.map((r) => r.id));
    this.onRemove(ids.map((r) => r.id));
  }

  async recount(folderId: string): Promise<{ total: number; unread: number }> {
    const [r] = await this.db
      .select({
        total: count(),
        unread: sql<number>`count(*) filter (where not ${mailMessages.seen})`.mapWith(Number),
      })
      .from(mailMessages)
      .where(eq(mailMessages.folderId, folderId));
    const res = { total: r?.total ?? 0, unread: r?.unread ?? 0 };
    await this.updateFolder(folderId, res);
    return res;
  }

  // ── 메시지 ──

  async insertMessages(rows: NewMessage[]): Promise<MessageRow[]> {
    if (rows.length === 0) return [];
    const out: MessageRow[] = [];
    for (let i = 0; i < rows.length; i += 200) {
      out.push(
        ...(await this.db
          .insert(mailMessages)
          .values(rows.slice(i, i + 200))
          .onConflictDoNothing({ target: [mailMessages.folderId, mailMessages.uid] })
          .returning()),
      );
    }
    if (out.length > 0) this.onChange(out.map((r) => r.id));
    return out;
  }

  async message(id: string): Promise<MessageRow | null> {
    if (!UUID.test(id)) return null;
    const [r] = await this.db.select().from(mailMessages).where(eq(mailMessages.id, id));
    return r ?? null;
  }

  async messages(ids: string[]): Promise<MessageRow[]> {
    const valid = ids.filter((id) => UUID.test(id));
    if (valid.length === 0) return [];
    return this.db.select().from(mailMessages).where(inArray(mailMessages.id, valid));
  }

  async uidsInRange(
    folderId: string,
  ): Promise<Array<{ id: string; uid: number; flags: string[] }>> {
    return this.db
      .select({ id: mailMessages.id, uid: mailMessages.uid, flags: mailMessages.flags })
      .from(mailMessages)
      .where(eq(mailMessages.folderId, folderId));
  }

  async setFlags(id: string, flags: string[]): Promise<void> {
    await this.db
      .update(mailMessages)
      .set({
        flags,
        seen: flags.includes("\\Seen"),
        flagged: flags.includes("\\Flagged"),
        answered: flags.includes("\\Answered"),
      })
      .where(eq(mailMessages.id, id));
  }

  async patchMessages(
    ids: string[],
    patch: Partial<typeof mailMessages.$inferInsert>,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.db.update(mailMessages).set(patch).where(inArray(mailMessages.id, ids));
    this.onChange(ids);
  }

  async deleteMessages(rows: Array<{ id: string; accountId: string }>): Promise<void> {
    if (rows.length === 0) return;
    for (const r of rows) await this.removeRaw(r.accountId, [r.id]);
    await this.db.delete(mailMessages).where(
      inArray(
        mailMessages.id,
        rows.map((r) => r.id),
      ),
    );
    this.onChange(rows.map((r) => r.id));
    this.onRemove(rows.map((r) => r.id));
  }

  /**
   * 목록. folderIds가 여러 개면 통합 보기(통합 받은편지함). 최신순, 커서 페이지.
   */
  async list(opts: {
    folderIds: string[];
    limit: number;
    cursor: { date: Date; id: string } | null;
    unread?: boolean;
    flagged?: boolean;
    q?: string;
    /** 보낸 사람 이름/주소 일부 (T15.14) */
    from?: string;
    /** 이 시각 이후 (포함) */
    since?: Date;
    /** 이 시각 이전 (미포함) */
    until?: Date;
  }): Promise<{ items: MessageRow[]; next: string | null }> {
    if (opts.folderIds.length === 0) return { items: [], next: null };
    const conds = [inArray(mailMessages.folderId, opts.folderIds)];
    if (opts.cursor !== null) {
      const c = opts.cursor;
      // date는 NOT NULL이라 OR 형태와 같고, 행 비교라야 (folder_id, date desc, id desc) 인덱스를 탄다
      conds.push(
        sql`(${mailMessages.date}, ${mailMessages.id}) < (${c.date.toISOString()}::timestamptz, ${c.id}::uuid)`,
      );
    }
    if (opts.unread === true) conds.push(eq(mailMessages.seen, false));
    if (opts.flagged === true) conds.push(eq(mailMessages.flagged, true));
    if (opts.from !== undefined && opts.from.trim() !== "")
      conds.push(sql`${mailMessages.from}::text ilike ${likePattern(opts.from)}`);
    if (opts.since !== undefined)
      conds.push(sql`${mailMessages.date} >= ${opts.since.toISOString()}::timestamptz`);
    if (opts.until !== undefined)
      conds.push(sql`${mailMessages.date} < ${opts.until.toISOString()}::timestamptz`);
    if (opts.q !== undefined && opts.q.trim() !== "") {
      const like = likePattern(opts.q);
      const match = or(
        sql`${mailMessages.subject} ilike ${like}`,
        sql`${mailMessages.from}::text ilike ${like}`,
        sql`${mailMessages.to}::text ilike ${like}`,
        sql`coalesce(${mailMessages.snippet}, '') ilike ${like}`,
      );
      if (match !== undefined) conds.push(match);
    }
    const rows = await this.db
      .select()
      .from(mailMessages)
      .where(and(...conds))
      .orderBy(desc(mailMessages.date), desc(mailMessages.id))
      .limit(opts.limit + 1);
    const items = rows.slice(0, opts.limit);
    const last = items.at(-1);
    return {
      items,
      next: rows.length > opts.limit && last !== undefined ? encodeCursor(last) : null,
    };
  }

  /** 받은편지함의 최신 메시지 (스레드/알림용) */
  async byMessageId(accountId: string, messageId: string): Promise<MessageRow | null> {
    const [r] = await this.db
      .select()
      .from(mailMessages)
      .where(and(eq(mailMessages.accountId, accountId), eq(mailMessages.messageId, messageId)))
      .limit(1);
    return r ?? null;
  }

  // ── 원문 파일 ──

  rawPath(accountId: string, id: string): string {
    if (!UUID.test(accountId) || !UUID.test(id)) throw new Error("잘못된 메시지 ID");
    return path.join(this.root, accountId, id.slice(0, 2), `${id}.eml`);
  }

  async readRaw(accountId: string, id: string): Promise<Buffer | null> {
    try {
      return await readFile(this.rawPath(accountId, id));
    } catch {
      return null;
    }
  }

  async writeRaw(accountId: string, id: string, source: Buffer): Promise<void> {
    const p = this.rawPath(accountId, id);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, source, { mode: 0o600 });
    this.onChange([id]);
  }

  async removeRaw(accountId: string, ids: string[]): Promise<void> {
    for (const id of ids) await rm(this.rawPath(accountId, id), { force: true });
  }

  /** 지워진 계정의 원문 디렉터리를 치운다 */
  async removeAccountDirs(keep: string[]): Promise<number> {
    let names: string[] = [];
    try {
      names = await readdir(this.root);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (UUID.test(name) && !keep.includes(name)) {
        await rm(path.join(this.root, name), { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }

  draftDir(draftId: string): string {
    if (!UUID.test(draftId)) throw new Error("잘못된 초안 ID");
    return path.join(this.root, "drafts", draftId);
  }
}
