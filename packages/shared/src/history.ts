import { z } from "zod";

// 버전 히스토리 (SPEC 7.18)와 공유 링크 (SPEC 7.19) API 형식. 웹과 gateway가 함께 쓴다.

// ── 버전 ──

export const VERSION_SOURCES = [
  "web",
  "upload",
  "agent",
  "automation",
  "external",
  "restore",
  "baseline",
] as const;
export type VersionSource = (typeof VERSION_SOURCES)[number];

export const VERSION_SOURCE_LABEL: Record<VersionSource, string> = {
  web: "웹",
  upload: "업로드",
  agent: "에이전트",
  automation: "자동화",
  external: "변경 감지",
  restore: "복원",
  baseline: "기준 버전",
};

/** 화면 표시: "에이전트가 쓰기 전", "웹 저장" */
export function versionLabel(source: VersionSource, phase: "before" | "after"): string {
  if (source === "baseline") return "기준 버전";
  if (source === "external") return phase === "before" ? "변경 전" : "변경 감지 (SMB 등)";
  if (phase === "before") {
    if (source === "agent") return "에이전트가 쓰기 전";
    if (source === "automation") return "자동화가 쓰기 전";
    if (source === "restore") return "복원 전";
    return `${VERSION_SOURCE_LABEL[source]} 덮어쓰기 전`;
  }
  if (source === "web") return "웹 저장";
  if (source === "upload") return "업로드";
  if (source === "agent") return "에이전트가 씀";
  if (source === "automation") return "자동화가 씀";
  return "복원";
}

export const fileVersionSchema = z.object({
  id: z.uuid(),
  path: z.string(),
  size: z.number(),
  mtime: z.string().nullable(),
  source: z.enum(VERSION_SOURCES),
  phase: z.enum(["before", "after"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type FileVersion = z.infer<typeof fileVersionSchema>;

export const versionListSchema = z.object({
  path: z.string(),
  items: z.array(fileVersionSchema),
  /** 지금 파일 (없으면 exists=false). etag는 내용 SHA-256 앞 20자 (메모 etag와 같다) */
  current: z.object({
    exists: z.boolean(),
    etag: z.string().nullable(),
    size: z.number().nullable(),
  }),
  /** 이 경로가 버전 기록 대상인가 (아니면 이유) */
  tracked: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
});
export type VersionList = z.infer<typeof versionListSchema>;

export const deletedVersionsSchema = z.object({
  items: z.array(
    z.object({
      path: z.string(),
      count: z.number(),
      lastAt: z.string(),
      deletedAt: z.string(),
      size: z.number(),
      latestId: z.uuid(),
    }),
  ),
});
export type DeletedVersions = z.infer<typeof deletedVersionsSchema>;

export const versionTextSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
});

export const versionRestoreSchema = z.object({
  path: z.string(),
  etag: z.string(),
  asCopy: z.boolean(),
});

export const versionUsageSchema = z.object({
  enabled: z.boolean(),
  paths: z.number(),
  versions: z.number(),
  deletedPaths: z.number(),
  /** 원본 크기 합 (버전마다) */
  logicalBytes: z.number(),
  /** 디스크에 실제로 쓴 크기 (중복 제거 + 압축 후) */
  storedBytes: z.number(),
  blobs: z.number(),
  /** 전체 용량 상한. 0이면 없음 */
  maxBytes: z.number(),
  lastPrunedAt: z.string().nullable(),
});
export type VersionUsage = z.infer<typeof versionUsageSchema>;

// ── 공유 링크 ──

export const SHARE_STATUSES = ["active", "expired", "exhausted", "revoked"] as const;
export type ShareStatus = (typeof SHARE_STATUSES)[number];

export const shareLinkSchema = z.object({
  id: z.uuid(),
  path: z.string(),
  kind: z.enum(["file", "dir"]),
  note: z.string().nullable(),
  hasPassword: z.boolean(),
  expiresAt: z.string(),
  maxDownloads: z.number().nullable(),
  downloadCount: z.number(),
  notify: z.boolean(),
  status: z.enum(SHARE_STATUSES),
  revokedAt: z.string().nullable(),
  lastAccessAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ShareLink = z.infer<typeof shareLinkSchema>;

export const shareCreatedSchema = z.object({
  link: shareLinkSchema,
  /** 생성 때 한 번만 돌려준다 */
  url: z.string(),
});

export const shareAccessSchema = z.object({
  items: z.array(
    z.object({
      id: z.number(),
      at: z.string(),
      ip: z.string().nullable(),
      userAgent: z.string().nullable(),
      result: z.enum(["view", "download", "password_failed", "denied"]),
      detail: z.string().nullable(),
    }),
  ),
});
export type ShareAccess = z.infer<typeof shareAccessSchema>;

export const shareConfigSchema = z.object({
  enabled: z.boolean(),
  defaultExpiryDays: z.number(),
  maxExpiryDays: z.number(),
  publicOrigin: z.string().nullable(),
});
export type ShareConfig = z.infer<typeof shareConfigSchema>;
