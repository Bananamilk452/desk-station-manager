import { mimeAccepted, type ShareTargetDef } from "@desk/module-sdk";
import type { ShareFile, ShareHandlerDef, ShareInput } from "@desk/module-sdk/server";
import {
  AppError,
  cleanShareText,
  ErrorCode,
  normalizeShareUrl,
  SHARE_TEXT_MAX,
  SHARE_TITLE_MAX,
  type ShareSaveResult,
  type ShareTargetInfo,
} from "@desk/shared";
import type { AuditService } from "../core/audit.ts";
import type { RequestInfo } from "../context.ts";
import type { Logger } from "../logger.ts";

// 공유 타깃 저장 (T13.10, T13.11, ADR 053) 🔒
// - 매니페스트 shareTargets + 저장 핸들러(모듈 `shareHandlers` 또는 코어)가 짝을 이룬 것만 쓴다.
// - 형식(`accepts`)에 없는 항목은 빼고, 크기/개수 상한을 넘으면 거부한다. 옵션은 핸들러 스키마로 검증한다.
// - 공유 내용은 외부 콘텐츠다. 감사 로그에는 내용 대신 개수/크기만 남긴다.

export interface ShareTargetEntry {
  moduleId: string;
  icon: string;
  def: ShareTargetDef;
  handler: ShareHandlerDef;
}

/** 공유 요청 원본 (검증 전) */
export interface RawShare {
  title?: unknown;
  text?: unknown;
  url?: unknown;
  files: ShareFile[];
}

const SAVE_TIMEOUT_MS = 120_000;

/** 파일 이름 정리: 경로 구분자 앞을 버리고 제어 문자를 지운다. 최종 검증은 핸들러(validateNewName)가 한다 */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // oxlint-disable-next-line no-control-regex -- 제어 문자를 지우는 것이 목적이다
  const stripped = base.replace(/[\u0000-\u001F\u007F]/g, "");
  const s = stripped.normalize("NFC").trim();
  return s.length > 200 ? s.slice(0, 200) : s;
}

/**
 * 받을 수 있는 형식만 남긴다. 링크가 http(s)가 아니면 텍스트로 옮긴다.
 * 크기/개수 상한을 넘으면 AppError, 형식이 맞지 않는 항목은 `skipped`에 적는다.
 */
export function filterShare(
  def: ShareTargetDef,
  raw: RawShare,
  limits: { maxBytes?: number } = {},
): { input: ShareInput; skipped: string[] } {
  const skipped: string[] = [];
  const a = def.accepts;
  let text = cleanShareText(raw.text, SHARE_TEXT_MAX);
  const rawUrl = typeof raw.url === "string" ? raw.url.trim() : "";
  let url = normalizeShareUrl(rawUrl);
  if (url === null && rawUrl !== "") {
    // 링크가 아닌 값은 텍스트 뒤에 붙인다 (javascript: 같은 스킴을 링크로 만들지 않는다)
    const extra = cleanShareText(rawUrl, 4096);
    if (extra !== null) text = text === null ? extra : `${text}\n${extra}`;
  }
  // 안드로이드 앱 중에는 링크를 text에만 담아 보내는 것이 많다
  if (url === null && text !== null && a.url === true && a.text !== true) {
    const found = normalizeShareUrl(/https?:\/\/\S+/.exec(text)?.[0]);
    if (found !== null) url = found;
  }
  const title = cleanShareText(raw.title, SHARE_TITLE_MAX);
  if (text !== null && a.text !== true) {
    skipped.push("텍스트");
    text = null;
  }
  if (url !== null && a.url !== true) {
    if (a.text === true) text = text === null ? url : `${text}\n${url}`;
    else skipped.push("링크");
    url = null;
  }
  const files: ShareFile[] = [];
  const spec = a.files;
  let rejectedType = 0;
  for (const f of raw.files) {
    if (spec === undefined || !mimeAccepted(spec.accept, f.type)) {
      rejectedType++;
      continue;
    }
    const max = Math.min(spec.maxBytes, limits.maxBytes ?? Number.MAX_SAFE_INTEGER);
    if (f.size > max || f.data.byteLength > max)
      throw new AppError(
        ErrorCode.BadRequest,
        `파일이 너무 큽니다: ${cleanFileName(f.name) || "이름 없음"} (최대 ${Math.floor(max / 1024 / 1024)}MB)`,
      );
    files.push({ ...f, name: cleanFileName(f.name) });
  }
  if (rejectedType > 0) skipped.push(`이 위치가 받지 않는 파일 ${rejectedType}개`);
  if (spec !== undefined && files.length > spec.maxCount)
    throw new AppError(ErrorCode.BadRequest, `파일은 한 번에 ${spec.maxCount}개까지 저장합니다`);
  const input: ShareInput = { title, text, url, files };
  if (text === null && url === null && files.length === 0 && (title === null || a.text !== true))
    throw new AppError(ErrorCode.BadRequest, "이 저장 위치가 받을 수 있는 내용이 없습니다");
  return { input, skipped };
}

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof Error) {
    // 시스템 오류(errno)는 디스크 경로가 들어 있어 그대로 보여 주지 않는다
    if ("code" in err && typeof err.code === "string" && /^E[A-Z]+$/.test(err.code))
      return new AppError(ErrorCode.Internal, "저장하지 못했습니다");
    if (err.name === "AbortError" || err.name === "TimeoutError")
      return new AppError(ErrorCode.Unavailable, "저장이 너무 오래 걸려 멈췄습니다");
    return new AppError(ErrorCode.BadRequest, err.message.slice(0, 300) || "저장하지 못했습니다");
  }
  return new AppError(ErrorCode.Internal, "저장하지 못했습니다");
}

export interface ShareTargetService {
  list: () => ShareTargetInfo[];
  get: (id: string) => ShareTargetEntry | null;
  save: (
    id: string,
    raw: RawShare,
    options: unknown,
    opts: {
      via: "share" | "capture";
      req?: RequestInfo | null;
      sessionId?: string | null;
      maxBytes?: number;
      meta?: Record<string, unknown>;
    },
  ) => Promise<ShareSaveResult>;
}

export function createShareTargetService(deps: {
  entries: () => ShareTargetEntry[];
  audit: AuditService;
  logger: Logger;
}): ShareTargetService {
  const get = (id: string) => deps.entries().find((e) => e.def.id === id) ?? null;
  return {
    list: () =>
      deps.entries().map((e) => ({
        id: e.def.id,
        moduleId: e.moduleId,
        name: e.def.name,
        icon: e.icon,
        accepts: e.def.accepts,
        ...(e.def.description === undefined ? {} : { description: e.def.description }),
      })),
    get,
    save: async (id, raw, options, opts) => {
      const entry = get(id);
      if (entry === null) throw new AppError(ErrorCode.NotFound, "저장 위치를 찾을 수 없습니다");
      const { input, skipped } = filterShare(
        entry.def,
        raw,
        opts.maxBytes === undefined ? {} : { maxBytes: opts.maxBytes },
      );
      const parsed = entry.handler.options.safeParse(options ?? {});
      if (!parsed.success)
        throw new AppError(
          ErrorCode.ValidationFailed,
          `저장 옵션이 올바르지 않습니다: ${parsed.error.issues[0]?.message ?? ""}`,
        );
      const meta = {
        target: id,
        via: opts.via,
        files: input.files.length,
        bytes: input.files.reduce((n, f) => n + f.size, 0),
        hasText: input.text !== null,
        hasUrl: input.url !== null,
        ...opts.meta,
      };
      try {
        const res = await entry.handler.save(input, parsed.data, {
          signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
          via: opts.via,
        });
        await deps.audit.record({
          action: `${opts.via}.save`,
          target: res.link ?? id,
          req: opts.req ?? null,
          sessionId: opts.sessionId ?? null,
          meta,
        });
        return {
          summary: res.summary,
          ...(res.link === undefined ? {} : { link: res.link }),
          skipped,
        };
      } catch (err) {
        const e = toAppError(err);
        if (e.status >= 500) deps.logger.warn({ err, target: id }, "share target save failed");
        await deps.audit.record({
          action: `${opts.via}.save`,
          target: id,
          success: false,
          req: opts.req ?? null,
          sessionId: opts.sessionId ?? null,
          meta: { ...meta, error: e.message },
        });
        throw e;
      }
    },
  };
}
