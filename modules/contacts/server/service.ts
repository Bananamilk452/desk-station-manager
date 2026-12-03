import { randomUUID } from "node:crypto";
import { DavClient, DavError, objectName, sameEtag } from "@desk/dav";
import { AccountAuthError, type ModuleContext } from "@desk/module-sdk/server";
import { davConfigSchema } from "@desk/shared";
import { z } from "zod";
import type { Contact, ContactInput, ImportPreviewItem, LookupItem } from "../shared/types.ts";
import { parseCsv } from "./csv.ts";
import { fetchGoogleContacts } from "./google.ts";
import {
  isStrong,
  isSubset,
  keysOf,
  matchReasons,
  mergeContacts,
  normalizeName,
  toE164,
  type MatchReason,
} from "./normalize.ts";
import { buildVcard, displayName, parseVcards, updateVcard } from "./vcard.ts";

// 연락처 서비스 (SPEC 7.5, T3.25~T3.33). 원본은 Radicale 주소록(`/desk/contacts/`)이고 메모리에 캐시한다.
// 폰(DAVx⁵)이 /dav로 바꾼 내용은 ETag 비교로 다음 조회 때 반영된다 (양방향, T3.30).

export class ContactsError extends Error {
  override name = "ContactsError";
  readonly code: "not_found" | "invalid" | "conflict" | "unavailable" | "reauth";
  constructor(code: ContactsError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

interface Stored {
  uid: string;
  url: string;
  etag: string | null;
  raw: string;
  contact: ContactInput;
  rev: string | null;
}

const VCARD_TYPE = "text/vcard; charset=utf-8";
const ADDRESS_BOOK = "contacts/";
const SYNC_THROTTLE_MS = 10_000;

const settingsSchema = z.object({ defaultCountry: z.string().default("KR") });

export type ImportFormat = "vcf" | "csv" | "google" | "carddav";

export class ContactsService {
  readonly #ctx: ModuleContext;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #cache = new Map<string, Stored>();
  #lastSync = 0;
  #syncing: Promise<void> | null = null;

  constructor(ctx: ModuleContext, deps: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.#ctx = ctx;
    this.#fetch = deps.fetch ?? fetch;
    this.#now = deps.now ?? Date.now;
  }

  async country(): Promise<string> {
    const s = settingsSchema.safeParse(await this.#ctx.getSettings());
    return s.success ? s.data.defaultCountry : "KR";
  }

  #dav(): { client: DavClient; book: string } {
    const dav = this.#ctx.localDav;
    if (dav === null)
      throw new ContactsError("unavailable", "Radicale(CardDAV)이 설정되지 않았습니다");
    return {
      client: new DavClient({ serverUrl: dav.homeUrl, headers: dav.headers, fetch: this.#fetch }),
      book: new URL(ADDRESS_BOOK, dav.homeUrl).toString(),
    };
  }

  async ensureAddressBook(): Promise<void> {
    const { client, book } = this.#dav();
    if (await client.ensureAddressBook(book, "연락처"))
      this.#ctx.logger.info({}, "created local address book");
  }

  /** Radicale과 캐시를 맞춘다 (ETag 비교 + multiget) */
  async sync(force = false): Promise<void> {
    if (!force && this.#now() - this.#lastSync < SYNC_THROTTLE_MS) return;
    if (this.#syncing !== null) return this.#syncing;
    this.#syncing = this.#doSync().finally(() => {
      this.#syncing = null;
    });
    return this.#syncing;
  }

  async #doSync(): Promise<void> {
    const { client, book } = this.#dav();
    let listed;
    try {
      listed = await client.listEtags(book);
    } catch (err) {
      if (err instanceof DavError && err.status === 404) {
        await this.ensureAddressBook();
        listed = await client.listEtags(book);
      } else
        throw new ContactsError("unavailable", err instanceof Error ? err.message : "CardDAV 오류");
    }
    const byUrl = new Map([...this.#cache.values()].map((s) => [s.url, s]));
    const present = new Set(listed.map((l) => l.url));
    const changed = listed.filter((l) => !sameEtag(byUrl.get(l.url)?.etag ?? null, l.etag));
    const next = new Map([...this.#cache].filter(([, s]) => present.has(s.url)));
    for (const o of await client.multiget(
      book,
      "carddav",
      changed.map((c) => c.url),
    )) {
      const [card] = parseVcards(o.data);
      if (card === undefined) continue;
      for (const [k, s] of next) if (s.url === o.url) next.delete(k);
      const uid = card.uid ?? o.url;
      next.set(uid, {
        uid,
        url: o.url,
        etag: o.etag,
        raw: o.data,
        contact: card.contact,
        rev: card.rev,
      });
    }
    this.#cache = next;
    this.#lastSync = this.#now();
    // 폰 등 다른 곳에서 바뀐 연락처를 검색 인덱스에 반영한다 (T5.7, 해시가 같으면 건너뛴다)
    if (changed.length > 0 || next.size !== byUrl.size)
      void this.#ctx.search.resync("contact").catch(() => undefined);
  }

  #searchChanged(uid: string) {
    void this.#ctx.search.changed("contact", [uid]).catch(() => undefined);
  }

  #toContact(s: Stored, country: string): Contact {
    return {
      ...s.contact,
      uid: s.uid,
      phonesE164: s.contact.phones.map((p) => toE164(p.value, country)),
      updatedAt: s.rev ?? "",
    };
  }

  async list(): Promise<Contact[]> {
    await this.sync();
    const country = await this.country();
    return [...this.#cache.values()]
      .map((s) => this.#toContact(s, country))
      .toSorted((a, b) => displayName(a).localeCompare(displayName(b), "ko"));
  }

  async get(uid: string): Promise<Contact> {
    await this.sync();
    const s = this.#cache.get(uid);
    if (s === undefined) throw new ContactsError("not_found", "연락처를 찾을 수 없습니다");
    return this.#toContact(s, await this.country());
  }

  #check(input: ContactInput) {
    if (displayName(input) === "")
      throw new ContactsError("invalid", "이름, 전화번호, 이메일 중 하나는 있어야 합니다");
  }

  async create(input: ContactInput): Promise<Contact> {
    this.#check(input);
    const { client, book } = this.#dav();
    const uid = randomUUID();
    const url = new URL(objectName(uid, "vcf"), book).toString();
    const raw = buildVcard(uid, input);
    const { etag } = await this.#write(() => client.put(url, raw, VCARD_TYPE, { create: true }));
    const [card] = parseVcards(raw);
    const s: Stored = {
      uid,
      url,
      etag,
      raw,
      contact: card?.contact ?? input,
      rev: card?.rev ?? null,
    };
    this.#cache.set(uid, s);
    this.#ctx.publish("changed", { uid });
    this.#searchChanged(uid);
    return this.#toContact(s, await this.country());
  }

  async update(uid: string, input: ContactInput): Promise<Contact> {
    this.#check(input);
    await this.sync();
    const prev = this.#cache.get(uid);
    if (prev === undefined) throw new ContactsError("not_found", "연락처를 찾을 수 없습니다");
    const { client } = this.#dav();
    const raw = updateVcard(prev.raw, uid, input);
    const { etag } = await this.#write(() =>
      client.put(prev.url, raw, VCARD_TYPE, { etag: prev.etag }),
    );
    const [card] = parseVcards(raw);
    const s: Stored = {
      ...prev,
      etag,
      raw,
      contact: card?.contact ?? input,
      rev: card?.rev ?? null,
    };
    this.#cache.set(uid, s);
    this.#ctx.publish("changed", { uid });
    this.#searchChanged(uid);
    return this.#toContact(s, await this.country());
  }

  async remove(uid: string): Promise<void> {
    await this.sync();
    const prev = this.#cache.get(uid);
    if (prev === undefined) throw new ContactsError("not_found", "연락처를 찾을 수 없습니다");
    const { client } = this.#dav();
    await this.#write(() => client.delete(prev.url, prev.etag));
    this.#cache.delete(uid);
    this.#ctx.publish("changed", { uid });
    this.#searchChanged(uid);
  }

  async #write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DavError && err.conflict) {
        this.#lastSync = 0;
        throw new ContactsError(
          "conflict",
          "다른 기기에서 먼저 바뀌었습니다. 새로 고친 뒤 다시 시도하세요.",
        );
      }
      if (err instanceof DavError) throw new ContactsError("unavailable", err.message);
      throw err;
    }
  }

  // ── 다른 모듈용 조회 (T3.33) ──

  async lookup(q: string, limit = 10): Promise<LookupItem[]> {
    const needle = normalizeName(q);
    const digits = q.replaceAll(/\D/g, "");
    if (needle === "") return [];
    const scored: Array<{ score: number; item: LookupItem }> = [];
    for (const c of await this.list()) {
      const name = displayName(c);
      const n = normalizeName(name);
      let score = 0;
      if (n.startsWith(needle)) score = 100;
      else if (n.includes(needle)) score = 60;
      const email = c.emails.find((e) => e.value.toLowerCase().includes(q.trim().toLowerCase()));
      if (email !== undefined)
        score = Math.max(
          score,
          email.value.toLowerCase().startsWith(q.trim().toLowerCase()) ? 90 : 50,
        );
      const phone =
        digits.length >= 3
          ? c.phones.find((p) => p.value.replaceAll(/\D/g, "").includes(digits))
          : undefined;
      if (phone !== undefined) score = Math.max(score, 70);
      if (normalizeName(c.org).includes(needle)) score = Math.max(score, 30);
      if (score === 0) continue;
      scored.push({
        score,
        item: {
          uid: c.uid,
          name,
          email: email?.value ?? c.emails[0]?.value ?? null,
          phone: phone?.value ?? c.phones[0]?.value ?? null,
          org: c.org,
        },
      });
    }
    return scored
      .toSorted((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name, "ko"))
      .slice(0, limit)
      .map((s) => s.item);
  }

  // ── 가져오기 (T3.28~T3.32) ──

  async #incoming(
    format: ImportFormat,
    payload: { text?: string; accountId?: string },
  ): Promise<{ list: ContactInput[]; warnings: string[] }> {
    if (format === "vcf") {
      const cards = parseVcards(payload.text ?? "");
      return {
        list: cards.map((c) => c.contact),
        warnings: cards.length === 0 ? ["vCard를 찾지 못했습니다"] : [],
      };
    }
    if (format === "csv") {
      const r = parseCsv(payload.text ?? "");
      return { list: r.contacts, warnings: r.warnings };
    }
    const accountId = payload.accountId ?? "";
    const account = await this.#ctx.accounts.get(accountId);
    if (account === null || !account.services.includes("contacts"))
      throw new ContactsError("invalid", "연락처 기능이 있는 계정을 고르세요");
    try {
      if (format === "google") {
        if (account.kind !== "google") throw new ContactsError("invalid", "Google 계정이 아닙니다");
        return {
          list: await fetchGoogleContacts(this.#ctx.accounts, accountId, this.#fetch),
          warnings: [],
        };
      }
      // CardDAV 계정 (Nextcloud, iCloud 등)의 모든 주소록
      const cfg = davConfigSchema.safeParse(account.config);
      const cred = await this.#ctx.accounts.getCredentials(accountId);
      if (!cfg.success || cred?.kind !== "dav")
        throw new ContactsError("invalid", "CardDAV 계정 정보가 없습니다");
      const auth = `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString("base64")}`;
      const client = new DavClient({
        serverUrl: cfg.data.url,
        headers: { authorization: auth },
        fetch: this.#fetch,
      });
      const home = await client.discoverHome("carddav");
      const list: ContactInput[] = [];
      for (const book of await client.listCollections(home, "carddav")) {
        const etags = await client.listEtags(book.url);
        for (const o of await client.multiget(
          book.url,
          "carddav",
          etags.map((e) => e.url),
        )) {
          list.push(...parseVcards(o.data).map((c) => c.contact));
        }
      }
      return { list, warnings: [] };
    } catch (err) {
      if (err instanceof ContactsError) throw err;
      if (err instanceof AccountAuthError)
        throw new ContactsError("reauth", "계정을 다시 연결해야 합니다");
      throw new ContactsError(
        "unavailable",
        err instanceof Error ? err.message : "가져오지 못했습니다",
      );
    }
  }

  async preview(format: ImportFormat, payload: { text?: string; accountId?: string }) {
    const { list, warnings } = await this.#incoming(format, payload);
    const country = await this.country();
    // 1) 파일 안의 중복을 먼저 합친다 (전화/이메일이 같으면)
    const batch: Array<{ contact: ContactInput; keys: ReturnType<typeof keysOf> }> = [];
    let collapsed = 0;
    for (const c of list.slice(0, 5000)) {
      const keys = keysOf(c, country);
      const same = batch.find((b) => isStrong(matchReasons(b.keys, keys)));
      if (same !== undefined) {
        same.contact = mergeContacts(same.contact, c, country);
        same.keys = keysOf(same.contact, country);
        collapsed++;
      } else batch.push({ contact: c, keys });
    }
    // 2) 기존 연락처와 비교
    const existing = (await this.list()).map((c) => ({ c, keys: keysOf(c, country) }));
    const items: ImportPreviewItem[] = batch.map((b, index) => {
      const matches = existing
        .map((e) => ({
          uid: e.c.uid,
          name: displayName(e.c),
          reasons: matchReasons(b.keys, e.keys),
          c: e.c,
        }))
        .filter((m) => m.reasons.length > 0)
        .toSorted(
          (x, y) =>
            Number(isStrong(y.reasons)) - Number(isStrong(x.reasons)) ||
            y.reasons.length - x.reasons.length,
        )
        .slice(0, 5);
      const best = matches[0];
      const strong = best !== undefined && isStrong(best.reasons);
      const suggested: ImportPreviewItem["suggested"] =
        strong && isSubset(best.c, b.contact, country) ? "skip" : strong ? "merge" : "create";
      return {
        index,
        contact: b.contact,
        matches: matches.map(({ uid, name, reasons }) => ({ uid, name, reasons })),
        suggested,
        merged: strong ? mergeContacts(best.c, b.contact, country) : null,
      };
    });
    return { items, collapsed, warnings };
  }

  async commit(
    items: Array<{
      action: "create" | "merge" | "skip";
      contact: ContactInput;
      mergeUid: string | null;
    }>,
  ): Promise<{ created: number; merged: number; skipped: number; failed: number }> {
    const country = await this.country();
    const res = { created: 0, merged: 0, skipped: 0, failed: 0 };
    for (const it of items) {
      try {
        if (it.action === "skip" || displayName(it.contact) === "") {
          res.skipped++;
        } else if (it.action === "merge" && it.mergeUid !== null) {
          const base = await this.get(it.mergeUid);
          await this.update(it.mergeUid, mergeContacts(base, it.contact, country));
          res.merged++;
        } else {
          await this.create(it.contact);
          res.created++;
        }
      } catch (err) {
        res.failed++;
        this.#ctx.logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "contact import item failed",
        );
      }
    }
    return res;
  }

  /** 기존 연락처 중 같은 사람으로 보이는 묶음 (전화/이메일 일치) */
  async duplicates(): Promise<
    Array<{ uids: string[]; names: string[]; reasons: MatchReason[]; merged: ContactInput }>
  > {
    const country = await this.country();
    const all = (await this.list()).map((c) => ({ c, keys: keysOf(c, country) }));
    const parent = all.map((_, i) => i);
    const find = (i: number): number => {
      let r = i;
      while (parent[r] !== r) r = parent[r] ?? r;
      return r;
    };
    const reasonsOf = new Map<number, Set<MatchReason>>();
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i];
        const b = all[j];
        if (a === undefined || b === undefined) continue;
        const r = matchReasons(a.keys, b.keys);
        if (!isStrong(r)) continue;
        const ri = find(i);
        const rj = find(j);
        if (ri !== rj) parent[rj] = ri;
        const set = reasonsOf.get(ri) ?? new Set();
        for (const x of r) set.add(x);
        reasonsOf.set(ri, set);
      }
    }
    const groups = new Map<number, number[]>();
    all.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
    const out = [];
    for (const [root, idx] of groups) {
      if (idx.length < 2) continue;
      const members = idx.flatMap((i) => (all[i] === undefined ? [] : [all[i].c]));
      const first = members[0];
      if (first === undefined) continue;
      const merged = members
        .slice(1)
        .reduce<ContactInput>((acc, c) => mergeContacts(acc, c, country), first);
      out.push({
        uids: members.map((m) => m.uid),
        names: members.map((m) => displayName(m)),
        reasons: [...(reasonsOf.get(root) ?? [])],
        merged,
      });
    }
    return out;
  }

  /** 여러 연락처를 첫 번째로 합치고 나머지를 지운다 */
  async mergeUids(uids: string[]): Promise<Contact> {
    if (uids.length < 2) throw new ContactsError("invalid", "합칠 연락처를 둘 이상 고르세요");
    const country = await this.country();
    const list = await Promise.all(uids.map((u) => this.get(u)));
    const [first, ...rest] = list;
    if (first === undefined) throw new ContactsError("invalid", "연락처가 없습니다");
    const merged = rest.reduce<ContactInput>((acc, c) => mergeContacts(acc, c, country), first);
    const saved = await this.update(first.uid, merged);
    for (const r of rest) await this.remove(r.uid);
    return saved;
  }
}
