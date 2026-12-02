import { eq, isNull, schema } from "@desk/db";
import type { HttpsCheck } from "@desk/shared";
import type { Context } from "hono";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { hashPassword } from "../auth/password.ts";
import { generateRecoveryCode, RECOVERY_CODE_COUNT } from "../auth/tokens.ts";

export async function httpsCheck(c: Context<AppEnv>, core: Core): Promise<HttpsCheck> {
  const pub = await core.publicOrigin();
  const req = c.var.req;
  return {
    https: req.https,
    secureContext: req.secureContext,
    selfOrigin: req.selfOrigin,
    publicOrigin: pub,
    publicOriginIsHttps: pub === null ? null : pub.startsWith("https://"),
    matchesPublicOrigin: pub === null ? null : pub === req.selfOrigin,
    envPublicOrigin: core.config.envPublicOrigin,
  };
}

export async function passwordCredential(core: Core) {
  return core.db.query.credentials.findFirst({ where: eq(schema.credentials.type, "password") });
}

export async function setPassword(core: Core, password: string): Promise<void> {
  const passwordHash = await hashPassword(password);
  const existing = await passwordCredential(core);
  if (existing === undefined) {
    await core.db
      .insert(schema.credentials)
      .values({ type: "password", passwordHash, name: "password" });
  } else {
    await core.db
      .update(schema.credentials)
      .set({ passwordHash })
      .where(eq(schema.credentials.id, existing.id));
  }
}

/** 복구 코드를 새로 발급한다. 기존 코드는 모두 무효. 원문은 이 반환값으로만 1회 노출된다 (T1.11). */
export async function issueRecoveryCodes(core: Core): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  const hashes = await Promise.all(codes.map((code) => hashPassword(code.replace("-", ""))));
  await core.db.transaction(async (tx) => {
    await tx.delete(schema.recoveryCodes);
    await tx.insert(schema.recoveryCodes).values(hashes.map((codeHash) => ({ codeHash })));
  });
  return codes;
}

export async function unusedRecoveryCodes(core: Core) {
  return core.db.select().from(schema.recoveryCodes).where(isNull(schema.recoveryCodes.usedAt));
}
