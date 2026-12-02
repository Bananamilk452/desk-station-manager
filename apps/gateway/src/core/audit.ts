import { and, desc, eq, lt, schema, type Database } from "@desk/db";
import type { AuditItem } from "@desk/shared";
import type { RequestInfo } from "../context.ts";
import type { Logger } from "../logger.ts";
import { isRecord, redactDeep } from "./redact.ts";

export interface AuditEntry {
  action: string;
  success?: boolean;
  target?: string | null;
  meta?: Record<string, unknown>;
  req?: RequestInfo | null;
  sessionId?: string | null;
}

/** 감사 로그 (T1.31). meta는 저장 전에 시크릿을 가린다. 기록 실패는 요청을 실패시키지 않는다. */
export interface AuditService {
  record: (entry: AuditEntry) => Promise<void>;
  list: (q: {
    cursor?: number;
    limit: number;
    action?: string;
  }) => Promise<{ items: AuditItem[]; nextCursor: string | null }>;
}

export function createAuditService(db: Database, logger: Logger): AuditService {
  return {
    record: async (e) => {
      try {
        const meta = e.meta === undefined ? null : redactDeep(e.meta);
        await db.insert(schema.auditLog).values({
          action: e.action,
          success: e.success ?? true,
          target: e.target ?? null,
          ip: e.req?.ip ?? null,
          userAgent: e.req?.userAgent ?? null,
          sessionId: e.sessionId ?? null,
          meta: isRecord(meta) ? meta : null,
        });
      } catch (err) {
        logger.error({ err, action: e.action }, "audit log write failed");
      }
    },
    list: async ({ cursor, limit, action }) => {
      const conds = [];
      if (cursor !== undefined) conds.push(lt(schema.auditLog.id, cursor));
      if (action !== undefined) conds.push(eq(schema.auditLog.action, action));
      const rows = await db
        .select()
        .from(schema.auditLog)
        .where(conds.length === 0 ? undefined : and(...conds))
        .orderBy(desc(schema.auditLog.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          at: r.at.toISOString(),
          action: r.action,
          success: r.success,
          target: r.target,
          ip: r.ip,
          userAgent: r.userAgent,
          meta: r.meta ?? null,
        })),
        nextCursor: rows.length > limit ? String(page.at(-1)?.id ?? "") : null,
      };
    },
  };
}
