import { z } from "zod";

// 13단계: PWA 공유 타깃, 빠른 메모(`/api/capture`), API 토큰 (SPEC 7.15.2, ADR 052, 053)

/** 공유 텍스트/제목/URL 상한 (문자) */
export const SHARE_TEXT_MAX = 100_000;
export const SHARE_TITLE_MAX = 500;
export const SHARE_URL_MAX = 4096;

/** 호스트가 있는 http(s) 링크 (공백, 꺾쇠, 따옴표 없음) */
const SHARE_URL_RE = /^https?:\/\/[^\s/?#<>"'`\\]+(?:[/?#][^\s<>"'`\\]*)?$/i;

/** http(s) 링크만 링크로 받는다. 다른 스킴(`javascript:` 등)은 텍스트로만 다룬다 */
export function normalizeShareUrl(v: string | null | undefined): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "" || s.length > SHARE_URL_MAX) return null;
  return SHARE_URL_RE.test(s) ? s : null;
}

/** 공유 텍스트 정리: 제어 문자 제거, NFC, 앞뒤 공백. 비면 null */
export function cleanShareText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // oxlint-disable-next-line no-control-regex -- 제어 문자를 지우는 것이 목적이다
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").normalize("NFC");
  const t = s.trim();
  if (t === "") return null;
  return t.length > max ? t.slice(0, max) : t;
}

export const CAPTURE_KINDS = ["note", "task", "file"] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

/** `POST /api/capture` JSON 본문 (multipart면 같은 이름의 필드 + `file`) */
export const captureInputSchema = z
  .object({
    kind: z.enum(CAPTURE_KINDS),
    title: z.string().max(SHARE_TITLE_MAX).optional(),
    text: z.string().max(SHARE_TEXT_MAX).optional(),
    url: z.string().max(SHARE_URL_MAX).optional(),
  })
  .strict();
export type CaptureInput = z.infer<typeof captureInputSchema>;

export const API_TOKEN_SCOPES = ["capture"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const apiTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** 토큰 앞부분 (구별용, 예: `dsk_cap_Ab12`) */
  prefix: z.string(),
  scope: z.enum(API_TOKEN_SCOPES),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  lastUsedIp: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

export const apiTokenListSchema = z.object({ items: z.array(apiTokenSchema) });
export const apiTokenCreatedSchema = z.object({ token: apiTokenSchema, secret: z.string() });

export const captureConfigSchema = z.object({
  /** 공개 주소 기준 `/api/capture` 전체 URL */
  endpoint: z.string(),
  noteInbox: z.string(),
  taskProject: z.string(),
  fileFolder: z.string(),
  maxFileMb: z.number(),
  ipAllowlist: z.array(z.string()),
  /** 저장 대상 모듈이 설치되어 있는가 */
  available: z.object({ note: z.boolean(), task: z.boolean(), file: z.boolean() }),
});
export type CaptureConfig = z.infer<typeof captureConfigSchema>;

/** `GET /api/share-targets` 항목: 매니페스트 shareTargets + 저장 핸들러가 있는 것만 */
export const shareTargetInfoSchema = z.object({
  id: z.string(),
  moduleId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  icon: z.string(),
  accepts: z.object({
    text: z.boolean().optional(),
    url: z.boolean().optional(),
    files: z
      .object({ accept: z.array(z.string()), maxBytes: z.number(), maxCount: z.number() })
      .optional(),
  }),
});
export type ShareTargetInfo = z.infer<typeof shareTargetInfoSchema>;
export const shareTargetListSchema = z.object({ items: z.array(shareTargetInfoSchema) });

export const shareSaveResultSchema = z.object({
  summary: z.string(),
  link: z.string().optional(),
  /** 형식이 맞지 않아 뺀 항목 (예: "파일 2개") */
  skipped: z.array(z.string()),
});
export type ShareSaveResult = z.infer<typeof shareSaveResultSchema>;
