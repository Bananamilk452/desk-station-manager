import { randomBytes } from "node:crypto";
import { eq, schema, type Database } from "@desk/db";
import type { LoginPolicy } from "@desk/shared";

export type OwnerRow = typeof schema.owner.$inferSelect;

/** 단일 owner 행 접근. 설치 여부는 요청마다 확인하므로 메모리에 캐시한다. */
export interface OwnerService {
  get: () => Promise<OwnerRow | null>;
  /** 마법사 시작 시 기본 행을 만든다 */
  ensure: () => Promise<OwnerRow>;
  update: (
    patch: Partial<
      Pick<
        OwnerRow,
        "locale" | "timezone" | "publicOrigin" | "loginPolicy" | "displayName" | "setupCompletedAt"
      >
    >,
  ) => Promise<OwnerRow>;
  isInstalled: () => Promise<boolean>;
  loginPolicy: () => Promise<LoginPolicy>;
  invalidate: () => void;
}

export function createOwnerService(db: Database): OwnerService {
  let cache: OwnerRow | null | undefined;

  const get = async () => {
    if (cache !== undefined) return cache;
    const row = await db.query.owner.findFirst({ where: eq(schema.owner.id, 1) });
    cache = row ?? null;
    return cache;
  };

  return {
    get,
    ensure: async () => {
      const existing = await get();
      if (existing !== null) return existing;
      await db
        .insert(schema.owner)
        .values({ id: 1, webauthnUserId: randomBytes(32).toString("base64url") })
        .onConflictDoNothing();
      cache = undefined;
      const row = await get();
      if (row === null) throw new Error("owner 행을 만들 수 없습니다");
      return row;
    },
    update: async (patch) => {
      const [row] = await db
        .update(schema.owner)
        .set(patch)
        .where(eq(schema.owner.id, 1))
        .returning();
      if (row === undefined) throw new Error("owner 행이 없습니다");
      cache = row;
      return row;
    },
    isInstalled: async () => (await get())?.setupCompletedAt != null,
    loginPolicy: async () => {
      const p = (await get())?.loginPolicy;
      return p === "password_and_passkey" ? p : "passkey_or_password";
    },
    invalidate: () => {
      cache = undefined;
    },
  };
}
