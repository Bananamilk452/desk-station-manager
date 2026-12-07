import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fromWebStream } from "@desk/module-files/streams";
import {
  AppError,
  ErrorCode,
  setupRestoreRepoInputSchema,
  SUPPORTED_LOCALES,
  type ArchiveSummary,
  type SetupState,
} from "@desk/shared";
import { BackupServiceError } from "../backup/client.ts";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { checkPasswordPolicy } from "../auth/password.ts";
import {
  finishPasskeyRegistration,
  passkeys,
  registrationResponseSchema,
  startPasskeyRegistration,
} from "../auth/passkeys.ts";
import { cookieOptions } from "../auth/sessions.ts";
import { signValue, verifySignedValue } from "../auth/tokens.ts";
import { validate } from "../http/validate.ts";
import {
  httpsCheck,
  issueRecoveryCodes,
  passwordCredential,
  setPassword,
  unusedRecoveryCodes,
} from "./helpers.ts";

// 최초 실행 마법사 API (T1.6~T1.13, SPEC 6.2). 설치가 끝나면 setupAndAuth 미들웨어가 전부 410으로 막는다.

const SETUP_COOKIE = "desk_setup";
const SETUP_TTL_MS = 2 * 60 * 60_000;

export const originSchema = z
  .url({ protocol: /^https?$/ })
  .refine((v) => {
    const u = new URL(v);
    return u.pathname === "/" && u.search === "" && u.hash === "" && u.username === "";
  }, "scheme://host[:port] 형식이어야 합니다 (경로 없음)")
  .transform((v) => new URL(v).origin);

export function isValidTimezone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

const basicsSchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES),
  timezone: z.string().max(64).refine(isValidTimezone, "알 수 없는 시간대입니다"),
  publicOrigin: originSchema.nullable(),
});

function requireSetupSession(core: Core): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const v = verifySignedValue(core.keys.sessionKey, "setup", getCookie(c, SETUP_COOKIE));
    if (v === null || !core.setupToken.active()) {
      throw new AppError(ErrorCode.Unauthorized, "설정 토큰을 먼저 입력하세요");
    }
    await next();
  };
}

async function setupState(c: Context<AppEnv>, core: Core): Promise<SetupState> {
  const owner = await core.owner.ensure();
  return {
    basics: {
      locale: owner.locale,
      timezone: owner.timezone,
      publicOrigin: owner.publicOrigin ?? core.config.envPublicOrigin,
    },
    passwordSet: (await passwordCredential(core))?.passwordHash != null,
    passkeyCount: (await passkeys(core)).length,
    recoveryIssued: (await unusedRecoveryCodes(core)).length > 0,
    httpsCheck: await httpsCheck(c, core),
    masterKey: { source: core.config.masterKey.source, path: core.config.masterKey.path },
    restoreAvailable: core.backup.client !== null,
  };
}

function requireBackupClient(core: Core) {
  const client = core.backup.client;
  if (client === null)
    throw new AppError(
      ErrorCode.Unavailable,
      "backup 서비스가 구성되지 않았습니다 (compose backup)",
    );
  return client;
}

function backupError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof BackupServiceError) {
    if (err.code === "WRONG_PASSWORD") return new AppError(ErrorCode.Forbidden, err.message);
    if (err.code === "BAD_ARCHIVE" || err.code === "BAD_REQUEST" || err.code === "BAD_SNAPSHOT")
      return new AppError(ErrorCode.ValidationFailed, err.message);
    if (err.code === "REPO_MISSING") return new AppError(ErrorCode.NotFound, err.message);
    return new AppError(ErrorCode.Unavailable, err.message);
  }
  return new AppError(ErrorCode.Internal, "복원 준비 중 오류가 발생했습니다");
}

function originChanged(
  backupOrigin: string | null,
  current: string | null,
  c: Context<AppEnv>,
): boolean {
  const now = current ?? c.var.req.selfOrigin;
  return backupOrigin !== null && backupOrigin !== now;
}

const DEFAULT_UPLOAD_MAX = 50 * 1024 ** 3;

/** 아카이브 업로드 (스트리밍, 크기 상한) → backup 서비스가 목록/매니페스트를 검사 → 호환성 요약 */
async function setupRestoreUpload(c: Context<AppEnv>, core: Core): Promise<ArchiveSummary> {
  const client = requireBackupClient(core);
  const bk = core.config.backup;
  if (bk === undefined)
    throw new AppError(ErrorCode.Unavailable, "backup 서비스가 구성되지 않았습니다");
  const max = bk.uploadMaxBytes > 0 ? bk.uploadMaxBytes : DEFAULT_UPLOAD_MAX;
  const declared = Number(c.req.header("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > max)
    throw new AppError(ErrorCode.ValidationFailed, "아카이브가 업로드 상한보다 큽니다");
  const body = c.req.raw.body;
  if (body === null) throw new AppError(ErrorCode.BadRequest, "아카이브 파일이 없습니다");
  const jobId = `u${randomBytes(9).toString("base64url")}`;
  const dir = path.join(bk.stagingDir, jobId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  let size = 0;
  try {
    await pipeline(
      fromWebStream(body),
      new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > max)
            cb(new AppError(ErrorCode.ValidationFailed, "아카이브가 업로드 상한보다 큽니다"));
          else cb(null, chunk);
        },
      }),
      createWriteStream(path.join(dir, "upload.tar"), { flags: "wx", mode: 0o600 }),
    );
    const r = await client.archiveInspect(jobId);
    await core.audit.record({
      action: "setup.restore_upload",
      req: c.var.req,
      meta: { size, appVersion: r.manifest.appVersion },
    });
    return core.restore.summarize(r.manifest, {
      jobId,
      size,
      snapshotTime: r.manifest.archive.snapshotTime,
      currentOrigin: (await core.publicOrigin()) ?? c.var.req.selfOrigin,
    });
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw backupError(err);
  }
}

export function setupRoutes(core: Core) {
  const guard = requireSetupSession(core);

  return (
    new Hono<AppEnv>()
      .post(
        "/token",
        validate("json", z.object({ token: z.string().min(1).max(256) })),
        async (c) => {
          const keys = [`setup-ip:${c.var.req.ip ?? "unknown"}`, "setup"];
          const decision = core.limiter.check(keys);
          if (!decision.allowed) {
            c.header("Retry-After", String(Math.ceil(decision.retryAfterMs / 1000)));
            throw new AppError(
              ErrorCode.RateLimited,
              "시도가 너무 많습니다. 잠시 후 다시 시도하세요",
            );
          }
          if (!core.setupToken.verify(c.req.valid("json").token)) {
            core.limiter.fail(keys);
            await core.audit.record({ action: "setup.token", success: false, req: c.var.req });
            throw new AppError(ErrorCode.Unauthorized, "설정 토큰이 올바르지 않습니다");
          }
          core.limiter.succeed(keys);
          await core.owner.ensure();
          setCookie(
            c,
            SETUP_COOKIE,
            signValue(core.keys.sessionKey, "setup", {}, SETUP_TTL_MS),
            cookieOptions(c.var.req, SETUP_TTL_MS / 1000),
          );
          await core.audit.record({ action: "setup.token", req: c.var.req });
          return c.json({ ok: true });
        },
      )
      .get("/state", guard, async (c) => c.json(await setupState(c, core)))
      .put("/basics", guard, validate("json", basicsSchema), async (c) => {
        const body = c.req.valid("json");
        await core.owner.update({
          locale: body.locale,
          timezone: body.timezone,
          publicOrigin: body.publicOrigin,
        });
        return c.json(await setupState(c, core));
      })
      .post(
        "/password",
        guard,
        validate("json", z.object({ password: z.string().max(1024) })),
        async (c) => {
          const { password } = c.req.valid("json");
          const policy = checkPasswordPolicy(password);
          if (!policy.ok) throw new AppError(ErrorCode.ValidationFailed, policy.reason);
          await setPassword(core, password);
          await core.audit.record({ action: "setup.password", req: c.var.req });
          return c.json(await setupState(c, core));
        },
      )
      .post("/passkey/options", guard, async (c) => c.json(await startPasskeyRegistration(c, core)))
      .post(
        "/passkey/verify",
        guard,
        validate(
          "json",
          z.object({ response: registrationResponseSchema, name: z.string().max(64).optional() }),
        ),
        async (c) => {
          const body = c.req.valid("json");
          await finishPasskeyRegistration(c, core, body.response, body.name);
          await core.audit.record({ action: "setup.passkey", req: c.var.req });
          return c.json(await setupState(c, core));
        },
      )
      .post("/recovery-codes", guard, async (c) => {
        const codes = await issueRecoveryCodes(core);
        await core.audit.record({ action: "setup.recovery_codes", req: c.var.req });
        return c.json({ codes });
      })
      // ── 백업에서 복원 (T14.10, ADR 054) 🔒: 설정 토큰 세션만, 설치 전에만(설치 후 /api/setup은 410) ──
      .post("/restore/upload", guard, async (c) => c.json(await setupRestoreUpload(c, core)))
      .post(
        "/restore/archive/start",
        guard,
        validate(
          "json",
          z.object({
            jobId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
            password: z.string().min(8).max(1024),
          }),
        ),
        async (c) => {
          const b = c.req.valid("json");
          const client = requireBackupClient(core);
          let snaps;
          try {
            snaps = await client.archiveOpen(b.jobId, b.password);
          } catch (err) {
            throw backupError(err);
          }
          const snap = snaps.items[0];
          if (snap === undefined)
            throw new AppError(ErrorCode.ValidationFailed, "아카이브에 스냅샷이 없습니다");
          const prepared = await core.restore.prepare(
            { kind: "staging", jobId: b.jobId },
            b.password,
            snap.id,
          );
          await core.audit.record({
            action: "setup.restore",
            req: c.var.req,
            meta: { source: "archive", fromVersion: prepared.manifest.appVersion },
          });
          core.restore.apply(prepared, {
            req: c.var.req,
            sessionId: null,
            originChanged: originChanged(
              prepared.manifest.publicOrigin,
              await core.publicOrigin(),
              c,
            ),
          });
          return c.json({ ok: true });
        },
      )
      .post(
        "/restore/repo/snapshots",
        guard,
        validate("json", setupRestoreRepoInputSchema),
        async (c) => {
          const b = c.req.valid("json");
          const repo = core.backup.repoFromInput(b.config, b.secrets);
          try {
            const r = await requireBackupClient(core).snapshots(repo, b.password);
            return c.json({
              items: r.items.map((s) => ({
                id: s.id,
                time: s.time,
                tags: s.tags,
                totalBytes: s.totalBytes,
                totalFiles: s.totalFiles,
              })),
            });
          } catch (err) {
            throw backupError(err);
          }
        },
      )
      .post(
        "/restore/repo/start",
        guard,
        validate(
          "json",
          setupRestoreRepoInputSchema.extend({ snapshot: z.string().regex(/^[0-9a-f]{8,64}$/) }),
        ),
        async (c) => {
          const b = c.req.valid("json");
          const repo = core.backup.repoFromInput(b.config, b.secrets);
          const prepared = await core.restore.prepare(repo, b.password, b.snapshot);
          await core.audit.record({
            action: "setup.restore",
            req: c.var.req,
            meta: {
              source: "repository",
              kind: b.config.kind,
              fromVersion: prepared.manifest.appVersion,
            },
          });
          core.restore.apply(prepared, {
            req: c.var.req,
            sessionId: null,
            originChanged: originChanged(
              prepared.manifest.publicOrigin,
              await core.publicOrigin(),
              c,
            ),
          });
          return c.json({ ok: true });
        },
      )
      .get("/restore/status", guard, (c) => c.json(core.maintenance.progress()))
      .post("/complete", guard, async (c) => {
        const state = await setupState(c, core);
        if (!state.passwordSet)
          throw new AppError(ErrorCode.BadRequest, "패스워드를 먼저 설정하세요");
        if (!state.recoveryIssued)
          throw new AppError(ErrorCode.BadRequest, "복구 코드를 먼저 발급하세요");
        await core.owner.update({ setupCompletedAt: new Date() });
        core.setupToken.revoke();
        deleteCookie(c, SETUP_COOKIE, { path: "/" });
        await core.sessions.create(c, "setup", c.var.req);
        await core.audit.record({ action: "setup.complete", req: c.var.req });
        core.logger.info("setup completed; /api/setup is now locked");
        return c.json({ ok: true });
      })
  );
}
