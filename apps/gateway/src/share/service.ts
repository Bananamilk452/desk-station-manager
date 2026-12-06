import { lstat } from "node:fs/promises";
import { and, desc, eq, isNotNull, lt, or, schema, sql, type Database } from "@desk/db";
import { walk } from "@desk/module-files/fs-utils";
import { isInsideRoot, resolveSafePath, toVirtualPath } from "@desk/module-files/safe-path";
import {
  isAgentProtectedPath,
  isReservedPath,
  joinPath,
  normalizeVirtualPath,
  PathError,
} from "@desk/module-files/shared/paths";
import { AppError, ErrorCode, type ShareAccess, type ShareLink } from "@desk/shared";
import type { AuditService } from "../core/audit.ts";
import { hashPassword } from "../auth/password.ts";
import type { Logger } from "../logger.ts";
import { shareSettingsSchema, type ShareSettings } from "../modules/core-modules.ts";
import { createAllowlist, type IpAllowlist } from "../security/ip.ts";
import { generateToken, hashToken, statusOf, tokenMatches, TOKEN_RE } from "./tokens.ts";

// 공유 링크 코어 서비스 (SPEC 7.19, T11.13~T11.20, ADR 048).
// 생성은 재인증한 세션의 API에서만 부른다. 모듈 ctx/에이전트 도구/자동화에는 이 서비스를 넘기지 않는다.

export const SHARE_MODULE_ID = "share";
export const SHARE_SWEEP_JOB = "share.sweep";
const DAY = 24 * 60 * 60_000;
/** 만료/폐기 뒤 링크를 남겨 두는 기간 (접근 기록 확인용) */
const KEEP_AFTER_END_MS = 30 * DAY;
export const MAX_FOLDER_ENTRIES = 2000;

export type LinkRow = typeof schema.shareLinks.$inferSelect;
export type AccessResult = "view" | "download" | "password_failed" | "denied";

export interface ShareTarget {
  virtual: string;
  real: string;
  kind: "file" | "dir";
  size: number;
}

export interface ShareService {
  filesRoot: string;
  settings: () => Promise<ShareSettings>;
  /** 공유 경로 허용 대역 (설정이 바뀌면 바로 반영) */
  allowlist: () => IpAllowlist;
  create: (input: {
    path: string;
    expiresAt: Date;
    maxDownloads: number | null;
    password: string | null;
    note: string | null;
    notify: boolean;
  }) => Promise<{ link: ShareLink; token: string }>;
  list: (filter?: { path?: string }) => Promise<ShareLink[]>;
  access: (id: string) => Promise<ShareAccess>;
  revoke: (id: string) => Promise<ShareLink | null>;
  /** 공개 경로: 토큰으로 링크를 찾는다. 형식이 틀리거나 없으면 null (상태는 따로 본다) */
  find: (token: string) => Promise<LinkRow | null>;
  /** 공개 경로: 링크가 가리키는 대상 (rel은 폴더 링크 안의 상대 경로). 없거나 범위 밖이면 null */
  target: (link: LinkRow, rel?: string | null) => Promise<ShareTarget | null>;
  /** 폴더 링크의 파일 목록 (일반 파일만, 링크 범위 안) */
  listFolder: (
    link: LinkRow,
  ) => Promise<{ items: Array<{ rel: string; size: number; mtime: number }>; partial: boolean }>;
  /** 다운로드 1회를 센다. 횟수가 남아 있지 않으면 false (원자적) */
  consume: (link: LinkRow) => Promise<boolean>;
  log: (
    linkId: string,
    result: AccessResult,
    info: { ip: string | null; userAgent: string | null; detail?: string | null },
  ) => Promise<void>;
  sweep: () => Promise<{ links: number; logs: number }>;
}

export function toLinkDto(r: LinkRow, now = new Date()): ShareLink {
  return {
    id: r.id,
    path: r.path,
    kind: r.kind === "dir" ? "dir" : "file",
    note: r.note,
    hasPassword: r.passwordHash !== null,
    expiresAt: r.expiresAt.toISOString(),
    maxDownloads: r.maxDownloads,
    downloadCount: r.downloadCount,
    notify: r.notify,
    status: statusOf(r, now),
    revokedAt: r.revokedAt?.toISOString() ?? null,
    lastAccessAt: r.lastAccessAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

/** 공유할 수 있는 경로인가 (루트, 내부 폴더, 에이전트 보호 폴더 제외) */
function shareablePath(virtual: string): boolean {
  return virtual !== "/" && !isReservedPath(virtual) && !isAgentProtectedPath(virtual);
}

export function createShareService(deps: {
  db: Database;
  logger: Logger;
  audit: AuditService;
  filesRoot: string;
  getSettings: () => Promise<Record<string, unknown>>;
  /** 설정이 바뀌면 부른다 (허용 대역 갱신) */
  subscribe: (fn: (values: Record<string, unknown>) => void) => void;
  now?: () => Date;
}): ShareService {
  const { db, filesRoot } = deps;
  const now = deps.now ?? (() => new Date());
  const settings = async () =>
    shareSettingsSchema.parse(await deps.getSettings().catch(() => ({})));

  let allowlist = createAllowlist(shareSettingsSchema.parse({}).ipAllowlist);
  const apply = (v: Record<string, unknown>) => {
    const parsed = shareSettingsSchema.safeParse(v);
    if (parsed.success) allowlist = createAllowlist(parsed.data.ipAllowlist);
  };
  void settings()
    .then((s) => {
      allowlist = createAllowlist(s.ipAllowlist);
    })
    .catch(() => undefined);
  deps.subscribe(apply);

  /** 대상 확인. 심볼릭 링크 자체는 공유하지 않는다 (마지막 구간을 풀지 않고 lstat) */
  const inspect = async (virtual: string) => {
    const r = await resolveSafePath(filesRoot, virtual, { mustExist: true, follow: false });
    const st = await lstat(r.real);
    const kind: "file" | "dir" | null = st.isFile() ? "file" : st.isDirectory() ? "dir" : null;
    return { r, st, kind };
  };

  const service: ShareService = {
    filesRoot,
    settings,
    allowlist: () => allowlist,

    create: async (input) => {
      const s = await settings();
      if (!s.enabled) throw new AppError(ErrorCode.Forbidden, "공유 링크 기능이 꺼져 있습니다");
      const t = now().getTime();
      const exp = input.expiresAt.getTime();
      if (!Number.isFinite(exp) || exp <= t)
        throw new AppError(ErrorCode.ValidationFailed, "만료 시각은 지금보다 뒤여야 합니다");
      if (exp > t + s.maxExpiryDays * DAY + 60_000)
        throw new AppError(
          ErrorCode.ValidationFailed,
          `만료는 최대 ${s.maxExpiryDays}일까지 정할 수 있습니다`,
        );
      let info: Awaited<ReturnType<typeof inspect>>;
      try {
        info = await inspect(input.path);
      } catch (err) {
        if (err instanceof PathError)
          throw new AppError(
            err.code === "NOT_FOUND" ? ErrorCode.NotFound : ErrorCode.BadRequest,
            err.message,
          );
        throw err;
      }
      if (!shareablePath(info.r.virtual))
        throw new AppError(ErrorCode.BadRequest, "이 위치는 공유할 수 없습니다");
      if (info.kind === null)
        throw new AppError(ErrorCode.BadRequest, "파일이나 폴더만 공유할 수 있습니다");
      const token = generateToken();
      const [row] = await db
        .insert(schema.shareLinks)
        .values({
          tokenHash: hashToken(token),
          path: info.r.virtual,
          kind: info.kind,
          note: input.note,
          passwordHash: input.password === null ? null : await hashPassword(input.password),
          expiresAt: input.expiresAt,
          maxDownloads: input.maxDownloads,
          notify: input.notify,
        })
        .returning();
      if (row === undefined) throw new Error("share link insert failed");
      return { link: toLinkDto(row, now()), token };
    },

    list: async (filter) => {
      const where =
        filter?.path === undefined
          ? undefined
          : eq(schema.shareLinks.path, normalizeVirtualPath(filter.path));
      const rows = await db
        .select()
        .from(schema.shareLinks)
        .where(where)
        .orderBy(desc(schema.shareLinks.createdAt))
        .limit(500);
      const n = now();
      return rows.map((r) => toLinkDto(r, n));
    },

    access: async (id) => {
      const rows = await db
        .select()
        .from(schema.shareAccessLog)
        .where(eq(schema.shareAccessLog.linkId, id))
        .orderBy(desc(schema.shareAccessLog.at))
        .limit(200);
      return {
        items: rows.map((r) => ({
          id: r.id,
          at: r.at.toISOString(),
          ip: r.ip,
          userAgent: r.userAgent,
          result:
            r.result === "download" || r.result === "password_failed" || r.result === "denied"
              ? r.result
              : "view",
          detail: r.detail,
        })),
      };
    },

    revoke: async (id) => {
      const [row] = await db
        .update(schema.shareLinks)
        .set({ revokedAt: sql`coalesce(${schema.shareLinks.revokedAt}, now())` })
        .where(eq(schema.shareLinks.id, id))
        .returning();
      return row === undefined ? null : toLinkDto(row, now());
    },

    find: async (token) => {
      if (!TOKEN_RE.test(token)) return null;
      const [row] = await db
        .select()
        .from(schema.shareLinks)
        .where(eq(schema.shareLinks.tokenHash, hashToken(token)))
        .limit(1);
      if (row === undefined || !tokenMatches(token, row.tokenHash)) return null;
      return row;
    },

    target: async (link, rel) => {
      try {
        const root = await inspect(link.path);
        if (root.kind === null || root.kind !== link.kind || !shareablePath(root.r.virtual))
          return null;
        if (rel === undefined || rel === null || rel === "" || rel === "/") {
          return {
            virtual: root.r.virtual,
            real: root.r.real,
            kind: root.kind,
            size: root.st.size,
          };
        }
        if (link.kind !== "dir") return null;
        const inner = normalizeVirtualPath(rel);
        if (inner === "/") return null;
        const v = joinPath(root.r.virtual, inner.slice(1));
        const t = await inspect(v);
        if (t.kind !== "file") return null;
        // 🔒 폴더 안의 링크가 공유 범위 밖(같은 볼륨의 다른 폴더)을 가리키는 경우까지 막는다
        if (!isInsideRoot(root.r.real, t.r.real)) return null;
        const realVirtual = await toVirtualPath(filesRoot, t.r.real);
        if (realVirtual === null || !shareablePath(realVirtual)) return null;
        return { virtual: t.r.virtual, real: t.r.real, kind: "file", size: t.st.size };
      } catch (err) {
        if (err instanceof PathError) return null;
        throw err;
      }
    },

    listFolder: async (link) => {
      const root = await service.target(link, null);
      if (root === null || root.kind !== "dir") return { items: [], partial: false };
      const items: Array<{ rel: string; size: number; mtime: number }> = [];
      let partial = false;
      for await (const w of walk(filesRoot, root.real)) {
        if (w.rel === "" || !w.stats.isFile()) continue;
        const rel = w.rel.normalize("NFC");
        if (!shareablePath(joinPath(root.virtual, rel))) continue;
        items.push({ rel, size: w.stats.size, mtime: Math.round(w.stats.mtimeMs) });
        if (items.length >= MAX_FOLDER_ENTRIES) {
          partial = true;
          break;
        }
      }
      items.sort((a, b) => a.rel.localeCompare(b.rel, "ko", { numeric: true }));
      return { items, partial };
    },

    consume: async (link) => {
      const rows = await db
        .update(schema.shareLinks)
        .set({
          downloadCount: sql`${schema.shareLinks.downloadCount} + 1`,
          lastAccessAt: now(),
        })
        .where(
          and(
            eq(schema.shareLinks.id, link.id),
            sql`${schema.shareLinks.revokedAt} is null`,
            sql`${schema.shareLinks.expiresAt} > now()`,
            or(
              sql`${schema.shareLinks.maxDownloads} is null`,
              sql`${schema.shareLinks.downloadCount} < ${schema.shareLinks.maxDownloads}`,
            ),
          ),
        )
        .returning({ id: schema.shareLinks.id });
      return rows.length > 0;
    },

    log: async (linkId, result, info) => {
      try {
        await db.insert(schema.shareAccessLog).values({
          linkId,
          result,
          ip: info.ip,
          userAgent: info.userAgent?.slice(0, 500) ?? null,
          detail: info.detail?.slice(0, 1000) ?? null,
        });
        if (result === "view")
          await db
            .update(schema.shareLinks)
            .set({ lastAccessAt: now() })
            .where(eq(schema.shareLinks.id, linkId));
      } catch (err) {
        deps.logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "share log failed",
        );
      }
    },

    sweep: async () => {
      const s = await settings();
      const t = now().getTime();
      const cutoff = new Date(t - KEEP_AFTER_END_MS);
      const ended = await db
        .delete(schema.shareLinks)
        .where(
          or(
            lt(schema.shareLinks.expiresAt, cutoff),
            and(isNotNull(schema.shareLinks.revokedAt), lt(schema.shareLinks.revokedAt, cutoff)),
          ),
        )
        .returning({ id: schema.shareLinks.id });
      const logs = await db
        .delete(schema.shareAccessLog)
        .where(lt(schema.shareAccessLog.at, new Date(t - s.accessLogRetentionDays * DAY)))
        .returning({ id: schema.shareAccessLog.id });
      if (ended.length > 0)
        await deps.audit.record({
          action: "share.sweep",
          meta: { links: ended.length, logs: logs.length },
        });
      return { links: ended.length, logs: logs.length };
    },
  };
  return service;
}
