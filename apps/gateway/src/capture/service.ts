import { and, desc, eq, isNull, schema, type Database } from "@desk/db";
import type { ShareFile } from "@desk/module-sdk/server";
import {
  AppError,
  ErrorCode,
  type ApiToken,
  type CaptureInput,
  type ShareSaveResult,
} from "@desk/shared";
import type { RequestInfo } from "../context.ts";
import type { AuditService } from "../core/audit.ts";
import { captureSettingsSchema, type CaptureSettings } from "../modules/core-modules.ts";
import { createAllowlist, type IpAllowlist } from "../security/ip.ts";
import type { ShareTargetService } from "../share-target/service.ts";
import { apiTokenMatches, generateApiToken, hashApiToken, prefixOf } from "./tokens.ts";

// 빠른 메모와 API 토큰 (T13.12, T13.13, ADR 053) 🔒
// - 토큰은 해시로만 저장하고, 발급(재인증)은 라우트에서 막는다. 범위는 `capture` 하나다.
// - 캡처는 공유 타깃 핸들러(notes/tasks/files)로만 저장한다. 에이전트 실행은 이 경로로 시작하지 않는다.

export const CAPTURE_MODULE_ID = "capture";

/** kind → 공유 타깃 ID. 에이전트(`agent.chat`)는 없다 (SPEC 7.15.2) */
export const CAPTURE_TARGETS = {
  note: "notes.note",
  task: "tasks.task",
  file: "files.save",
} as const;

const MAX_TOKENS = 50;

type TokenRow = typeof schema.apiTokens.$inferSelect;

function toToken(r: TokenRow): ApiToken {
  return {
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scope: "capture",
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    lastUsedIp: r.lastUsedIp,
    revokedAt: r.revokedAt?.toISOString() ?? null,
  };
}

export interface CaptureService {
  settings: () => Promise<CaptureSettings>;
  allowlist: () => IpAllowlist;
  listTokens: () => Promise<ApiToken[]>;
  createToken: (name: string) => Promise<{ token: ApiToken; secret: string }>;
  revokeToken: (id: string) => Promise<ApiToken | null>;
  /** 토큰 확인. 맞으면 마지막 사용 시각을 남기고 행을 돌려준다 */
  verify: (secret: string, ip: string | null) => Promise<ApiToken | null>;
  capture: (
    input: CaptureInput,
    file: ShareFile | null,
    opts: { token: ApiToken; req: RequestInfo },
  ) => Promise<ShareSaveResult>;
}

export function createCaptureService(deps: {
  db: Database;
  audit: AuditService;
  getSettings: () => Promise<Record<string, unknown>>;
  subscribe: (fn: (values: Record<string, unknown>) => void) => void;
  shareTargets: () => ShareTargetService;
  now?: () => Date;
}): CaptureService {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const settings = async () =>
    captureSettingsSchema.parse(await deps.getSettings().catch(() => ({})));

  let allowlist = createAllowlist(captureSettingsSchema.parse({}).ipAllowlist);
  void settings()
    .then((s) => {
      allowlist = createAllowlist(s.ipAllowlist);
    })
    .catch(() => undefined);
  deps.subscribe((v) => {
    const parsed = captureSettingsSchema.safeParse(v);
    if (parsed.success) allowlist = createAllowlist(parsed.data.ipAllowlist);
  });

  return {
    settings,
    allowlist: () => allowlist,

    listTokens: async () =>
      (await db.select().from(schema.apiTokens).orderBy(desc(schema.apiTokens.createdAt))).map(
        toToken,
      ),

    createToken: async (name) => {
      const active = await db
        .select({ id: schema.apiTokens.id })
        .from(schema.apiTokens)
        .where(isNull(schema.apiTokens.revokedAt));
      if (active.length >= MAX_TOKENS)
        throw new AppError(ErrorCode.Conflict, `토큰은 ${MAX_TOKENS}개까지 만들 수 있습니다`);
      const secret = generateApiToken();
      const [row] = await db
        .insert(schema.apiTokens)
        .values({
          name,
          tokenHash: hashApiToken(secret),
          prefix: prefixOf(secret),
          scope: "capture",
        })
        .returning();
      if (row === undefined) throw new Error("token insert failed");
      return { token: toToken(row), secret };
    },

    revokeToken: async (id) => {
      const [row] = await db
        .update(schema.apiTokens)
        .set({ revokedAt: now() })
        .where(and(eq(schema.apiTokens.id, id), isNull(schema.apiTokens.revokedAt)))
        .returning();
      if (row !== undefined) return toToken(row);
      const existing = await db.query.apiTokens.findFirst({ where: eq(schema.apiTokens.id, id) });
      return existing === undefined ? null : toToken(existing);
    },

    verify: async (secret, ip) => {
      // 해시로 찾은 뒤 상수 시간 비교를 한 번 더 한다 (인덱스 조회 시간은 토큰 내용과 무관한 해시에 대한 것)
      const hash = hashApiToken(secret);
      const row = await db.query.apiTokens.findFirst({
        where: eq(schema.apiTokens.tokenHash, hash),
      });
      if (row === undefined || row.revokedAt !== null || row.scope !== "capture") return null;
      if (!apiTokenMatches(secret, row.tokenHash)) return null;
      const at = now();
      await db
        .update(schema.apiTokens)
        .set({ lastUsedAt: at, lastUsedIp: ip })
        .where(eq(schema.apiTokens.id, row.id));
      return toToken({ ...row, lastUsedAt: at, lastUsedIp: ip });
    },

    capture: async (input, file, opts) => {
      const s = await settings();
      const targetId = CAPTURE_TARGETS[input.kind];
      const svc = deps.shareTargets();
      if (svc.get(targetId) === null)
        throw new AppError(ErrorCode.Unavailable, "저장할 앱이 설치되어 있지 않습니다");
      if (input.kind !== "file" && file !== null)
        throw new AppError(ErrorCode.BadRequest, "파일은 kind=file일 때만 보낼 수 있습니다");
      const options =
        input.kind === "note"
          ? { mode: "append", path: s.noteInbox }
          : input.kind === "task"
            ? { projectName: s.taskProject }
            : { folder: s.fileFolder };
      return svc.save(
        targetId,
        {
          title: input.title,
          text: input.text,
          url: input.url,
          files: file === null ? [] : [file],
        },
        options,
        {
          via: "capture",
          req: opts.req,
          maxBytes: s.maxFileMb * 1024 * 1024,
          // 키 이름에 token이 들어가면 감사 로그가 값을 가리므로 client로 둔다 (원문이 아니라 ID/앞부분)
          meta: { kind: input.kind, client: { id: opts.token.id, prefix: opts.token.prefix } },
        },
      );
    },
  };
}
