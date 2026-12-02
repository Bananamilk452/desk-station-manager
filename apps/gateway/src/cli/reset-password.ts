import { eq, schema, type Database } from "@desk/db";
import { checkPasswordPolicy, hashPassword } from "../auth/password.ts";

export class CliError extends Error {
  override name = "CliError";
}

/**
 * 패스워드 재설정 (T1.24, SPEC 6.3). 서버 콘솔에 접근할 수 있는 사람만 실행할 수 있다.
 * 새 패스워드를 저장하고 모든 세션을 끊는다. 패스키와 복구 코드는 그대로 둔다.
 */
export async function resetPassword(
  db: Database,
  password: string,
): Promise<{ revokedSessions: number }> {
  const owner = await db.query.owner.findFirst({ where: eq(schema.owner.id, 1) });
  if (owner?.setupCompletedAt == null)
    throw new CliError("아직 설치되지 않았습니다. 웹 설치 마법사를 먼저 진행하세요.");

  const policy = checkPasswordPolicy(password);
  if (!policy.ok) throw new CliError(policy.reason);

  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const existing = await tx.query.credentials.findFirst({
      where: eq(schema.credentials.type, "password"),
    });
    if (existing === undefined) {
      await tx
        .insert(schema.credentials)
        .values({ type: "password", name: "password", passwordHash });
    } else {
      await tx
        .update(schema.credentials)
        .set({ passwordHash })
        .where(eq(schema.credentials.id, existing.id));
    }
    const revoked = await tx.delete(schema.sessions).returning({ id: schema.sessions.id });
    await tx.insert(schema.auditLog).values({
      action: "auth.password.reset_cli",
      meta: { revokedSessions: revoked.length },
    });
    return { revokedSessions: revoked.length };
  });
}
