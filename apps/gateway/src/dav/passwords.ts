import { randomInt } from "node:crypto";
import { desc, eq, schema, sql, type Database } from "@desk/db";
import type { DavPassword } from "@desk/shared";
import { hmac } from "../auth/tokens.ts";

// DAV 전용 앱 비밀번호 (T3.12, ADR 020). 폰(DAVx⁵ 등)에는 메인 패스워드 대신 이것을 넣는다.
// 원문은 발급할 때 한 번만 보여 주고, DB에는 세션 키 HMAC만 둔다. 무작위 100비트라 느린 해시가 필요 없다.

export const DAV_USERNAME = "desk";
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 혼동 문자(0/o, 1/l/i) 제외, 31자
const GROUPS = 4;
const GROUP_LEN = 5;
export const MAX_DAV_PASSWORDS = 20;

export function generateAppPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    let s = "";
    for (let i = 0; i < GROUP_LEN; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(s);
  }
  return groups.join("-");
}

/** 입력 정규화: 대소문자, 공백, 하이픈 무시 */
export function normalizeAppPassword(input: string): string {
  return input.toLowerCase().replaceAll(/[\s-]/g, "");
}

export interface DavPasswordService {
  list: () => Promise<DavPassword[]>;
  create: (name: string) => Promise<{ item: DavPassword; password: string }>;
  revoke: (id: string) => Promise<boolean>;
  /** 맞으면 비밀번호 ID, 아니면 null */
  verify: (password: string) => Promise<string | null>;
}

function toItem(r: typeof schema.davAppPasswords.$inferSelect): DavPassword {
  return {
    id: r.id,
    name: r.name,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
  };
}

export function createDavPasswordService(
  db: Database,
  key: Buffer,
  now: () => number = Date.now,
): DavPasswordService {
  const hashOf = (password: string) =>
    hmac(key, `dav-app-password:${normalizeAppPassword(password)}`);
  return {
    list: async () =>
      (
        await db.query.davAppPasswords.findMany({
          orderBy: [desc(schema.davAppPasswords.createdAt)],
        })
      ).map(toItem),
    create: async (name) => {
      const count = await db.$count(schema.davAppPasswords);
      if (count >= MAX_DAV_PASSWORDS)
        throw new Error(`앱 비밀번호는 ${MAX_DAV_PASSWORDS}개까지 만들 수 있습니다`);
      const password = generateAppPassword();
      const [row] = await db
        .insert(schema.davAppPasswords)
        .values({ name, hash: hashOf(password) })
        .returning();
      if (row === undefined) throw new Error("앱 비밀번호를 만들지 못했습니다");
      return { item: toItem(row), password };
    },
    revoke: async (id) => {
      const rows = await db
        .delete(schema.davAppPasswords)
        .where(eq(schema.davAppPasswords.id, id))
        .returning({ id: schema.davAppPasswords.id });
      return rows.length > 0;
    },
    verify: async (password) => {
      const normalized = normalizeAppPassword(password);
      if (normalized.length !== GROUPS * GROUP_LEN) return null;
      const row = await db.query.davAppPasswords.findFirst({
        where: eq(schema.davAppPasswords.hash, hashOf(normalized)),
      });
      if (row === undefined) return null;
      // 마지막 사용 시각은 5분에 한 번만 갱신한다 (동기화 요청이 많다)
      if (row.lastUsedAt === null || now() - row.lastUsedAt.getTime() > 5 * 60_000) {
        await db
          .update(schema.davAppPasswords)
          .set({ lastUsedAt: sql`now()` })
          .where(eq(schema.davAppPasswords.id, row.id));
      }
      return row.id;
    },
  };
}
