import { z } from "zod";

// gateway ↔ backup 서비스 내부 API 계약 (SPEC 7.22, ADR 054). 양쪽이 같은 zod 스키마로 검증한다.
// 저장소 자격증명과 백업 암호는 요청마다 gateway가 secrets에서 꺼내 보낸다. 서비스는 디스크에 남기지 않는다.

/** 백업 대상 볼륨. backup 컨테이너의 `/backup-src/<id>`에 읽기 전용으로 붙는다 */
export const SOURCE_IDS = [
  "config",
  "files",
  "mail",
  "dav",
  "versions",
  "terminal-home",
  "kdeconnect-state",
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];
export const sourceIdSchema = z.enum(SOURCE_IDS);

/** 기본으로 백업하는 볼륨. kdeconnect-state는 선택 */
export const DEFAULT_SOURCES: readonly SourceId[] = [
  "config",
  "files",
  "mail",
  "dav",
  "versions",
  "terminal-home",
];

export const DB_IDS = ["desk", "hindsight"] as const;
export type DbId = (typeof DB_IDS)[number];

/** 스냅샷 안의 고정 경로 (restic은 절대 경로를 그대로 남긴다) */
export const SNAPSHOT_SRC_ROOT = "/backup-src";
export const SNAPSHOT_WORK_DIR = "/staging/.work";
export const SNAPSHOT_MANIFEST = `${SNAPSHOT_WORK_DIR}/desk-backup.json`;
export const SNAPSHOT_HOST = "desk-station";
export const SNAPSHOT_TAG = "desk";

export const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const jobIdSchema = z.string().regex(JOB_ID_PATTERN);
export const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8,64}$/;
export const snapshotIdSchema = z.string().regex(SNAPSHOT_ID_PATTERN);

const hostSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/, "호스트 이름 형식 오류");

/** 저장소 안 경로/접두사: 제어 문자, `..` 금지 */
const safeRelPath = z
  .string()
  .max(512)
  // oxlint-disable-next-line no-control-regex
  .regex(/^[^\0-\x1f\x7f\\]*$/, "제어 문자나 역슬래시는 쓸 수 없습니다")
  .refine((p) => !p.split("/").some((s) => s === ".."), "`..`는 쓸 수 없습니다");

export const localRepoSchema = z.object({
  kind: z.literal("local"),
  /** `BACKUP_LOCAL_ROOT`(기본 /backup-local) 아래 상대 경로 */
  path: safeRelPath.min(1),
});

export const s3RepoSchema = z.object({
  kind: z.literal("s3"),
  endpoint: z.url({ protocol: /^https?$/ }),
  bucket: z
    .string()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/, "버킷 이름 형식 오류"),
  prefix: safeRelPath.default(""),
  region: z
    .string()
    .max(64)
    .regex(/^[a-z0-9-]*$/)
    .default(""),
  pathStyle: z.boolean().default(true),
  accessKeyId: z.string().min(1).max(256),
  secretAccessKey: z.string().min(1).max(512),
});

export const sftpRepoSchema = z.object({
  kind: z.literal("sftp"),
  host: hostSchema,
  port: z.number().int().min(1).max(65535).default(22),
  user: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._@-]+$/, "사용자 이름 형식 오류"),
  path: safeRelPath.min(1),
  /** OpenSSH 개인 키 (암호 없는 키) */
  privateKey: z.string().min(1).max(16_384),
  /** known_hosts 줄. 비우면 처음 접속한 호스트 키를 기억한다 (accept-new) */
  knownHosts: z.string().max(16_384).default(""),
});

export const restRepoSchema = z.object({
  kind: z.literal("rest"),
  url: z.url({ protocol: /^https?$/ }),
  username: z.string().max(256).default(""),
  password: z.string().max(512).default(""),
});

/** 업로드한 아카이브를 풀어 둔 저장소 (`/staging/<jobId>/repo`). 읽기 작업에만 쓴다 */
export const stagingRepoSchema = z.object({ kind: z.literal("staging"), jobId: jobIdSchema });

export const repoSchema = z.discriminatedUnion("kind", [
  localRepoSchema,
  s3RepoSchema,
  sftpRepoSchema,
  restRepoSchema,
  stagingRepoSchema,
]);
export type RepoSpec = z.infer<typeof repoSchema>;
export type RemoteRepoSpec = Exclude<RepoSpec, { kind: "staging" }>;

export const passwordSchema = z.string().min(8).max(1024);

const withRepo = { repo: repoSchema, password: passwordSchema };

// ── 매니페스트 ──

export const migrationLevelSchema = z.object({
  /** 적용된 마이그레이션 수 (drizzle 저널 항목 수) */
  count: z.number().int().min(0),
  /** 마지막 마이그레이션 태그 (`0011_phase14_backup`) */
  last: z.string().max(200).nullable(),
});
export type MigrationLevel = z.infer<typeof migrationLevelSchema>;

/** 스냅샷 안 `desk-backup.json`과 아카이브의 `desk-archive.json`에 같은 내용이 들어간다 */
export const backupManifestSchema = z.object({
  format: z.literal(1),
  app: z.literal("desk-station"),
  appVersion: z.string().max(64),
  migration: migrationLevelSchema,
  createdAt: z.string().max(64),
  publicOrigin: z.string().max(512).nullable(),
  /** 마스터 키 출처와 지문 (키 자체가 아니다). env/secret이면 config에 키가 없다 */
  masterKey: z.object({
    source: z.enum(["env", "docker-secret", "config-file", "generated"]),
    fingerprint: z.string().regex(/^[0-9a-f]{16,64}$/),
  }),
  sources: z.array(sourceIdSchema),
  dbs: z.object({ desk: z.boolean(), hindsight: z.boolean() }),
});
export type BackupManifest = z.infer<typeof backupManifestSchema>;

export const archiveManifestSchema = backupManifestSchema.extend({
  archive: z.object({
    snapshotId: snapshotIdSchema,
    snapshotTime: z.string().max(64),
    exportedAt: z.string().max(64),
  }),
});
export type ArchiveManifest = z.infer<typeof archiveManifestSchema>;

// ── 요청 ──

export const repoRequest = z.object(withRepo);

export const backupRequest = z.object({
  ...withRepo,
  sources: z.array(sourceIdSchema).min(1).max(SOURCE_IDS.length),
  hindsight: z.boolean().default(false),
  tags: z
    .array(z.string().regex(/^[a-z0-9_-]{1,32}$/))
    .max(8)
    .default([]),
  manifest: backupManifestSchema.omit({ sources: true, dbs: true }),
});
export type BackupRequest = z.input<typeof backupRequest>;

export const lsRequest = z.object({
  ...withRepo,
  snapshot: snapshotIdSchema,
  source: sourceIdSchema,
  /** 볼륨 루트 기준 폴더 (`/`, `/Documents`) */
  path: z.string().max(4096).startsWith("/"),
});

export const restoreRequest = z.object({
  ...withRepo,
  snapshot: snapshotIdSchema,
  source: sourceIdSchema,
  /** 볼륨 루트 기준 경로 (파일 또는 폴더) */
  paths: z.array(z.string().max(4096).startsWith("/")).min(1).max(200),
  jobId: jobIdSchema,
});

export const restoreFullRequest = z.object({
  ...withRepo,
  snapshot: snapshotIdSchema,
  jobId: jobIdSchema,
});

export const forgetRequest = z.object({
  ...withRepo,
  keep: z.object({
    daily: z.number().int().min(0).max(3650),
    weekly: z.number().int().min(0).max(520),
    monthly: z.number().int().min(0).max(1200),
  }),
});

export const checkRequest = z.object({
  ...withRepo,
  /** `--read-data-subset` 비율(%) 0이면 메타데이터만 */
  readDataPercent: z.number().int().min(0).max(100).default(0),
});

export const keyPasswdRequest = z.object({ ...withRepo, newPassword: passwordSchema });

export const exportRequest = z.object({
  ...withRepo,
  snapshot: snapshotIdSchema,
  jobId: jobIdSchema,
  exportedAt: z.string().max(64),
});

export const archiveInspectRequest = z.object({ jobId: jobIdSchema });
export const archiveOpenRequest = z.object({ jobId: jobIdSchema, password: passwordSchema });

export const dbRestoreRequest = z.object({ jobId: jobIdSchema, db: z.enum(DB_IDS) });
export const stagingDeleteRequest = z.object({ jobId: jobIdSchema });

// ── 응답 ──

export const REPO_STATES = ["ok", "missing", "wrong_password", "locked", "error"] as const;
export const repoStatusResponse = z.object({
  state: z.enum(REPO_STATES),
  message: z.string(),
});
export type RepoStatus = z.infer<typeof repoStatusResponse>;

export const snapshotSchema = z.object({
  id: snapshotIdSchema,
  time: z.string(),
  tags: z.array(z.string()),
  paths: z.array(z.string()),
  /** restic 0.17+ 스냅샷 요약 (없을 수 있다) */
  totalBytes: z.number().nullable(),
  totalFiles: z.number().nullable(),
});
export type SnapshotInfo = z.infer<typeof snapshotSchema>;
export const snapshotsResponse = z.object({ items: z.array(snapshotSchema) });

export const lsEntrySchema = z.object({
  name: z.string(),
  type: z.enum(["file", "dir", "symlink", "other"]),
  /** 볼륨 루트 기준 경로 */
  path: z.string(),
  size: z.number().nullable(),
  mtime: z.string().nullable(),
});
export type LsEntry = z.infer<typeof lsEntrySchema>;
export const lsResponse = z.object({ items: z.array(lsEntrySchema), truncated: z.boolean() });

export const restoreResponse = z.object({
  /** staging 안 결과 폴더 (`<jobId>/out`): 요청 경로가 볼륨 루트 기준으로 그대로 놓인다 */
  dir: z.string(),
  files: z.number(),
  bytes: z.number(),
});

export const restoreFullResponse = z.object({
  /** staging 안 결과 폴더 (`<jobId>/full`) */
  dir: z.string(),
  manifest: backupManifestSchema,
});

export const backupEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("phase"),
    phase: z.enum(["dump", "upload"]),
    message: z.string(),
  }),
  z.object({
    type: z.literal("progress"),
    percent: z.number(),
    bytesDone: z.number(),
    totalBytes: z.number(),
    filesDone: z.number(),
    totalFiles: z.number(),
  }),
  z.object({
    type: z.literal("done"),
    snapshotId: snapshotIdSchema,
    dataAdded: z.number(),
    totalBytes: z.number(),
    totalFiles: z.number(),
    dbs: z.object({ desk: z.boolean(), hindsight: z.boolean() }),
    warnings: z.array(z.string()),
  }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type BackupEvent = z.infer<typeof backupEvent>;

export const exportResponse = z.object({ file: z.string(), size: z.number() });
export const archiveInspectResponse = z.object({
  manifest: archiveManifestSchema,
  size: z.number(),
});
export const forgetResponse = z.object({ removed: z.number(), kept: z.number() });
export const checkResponse = z.object({ ok: z.boolean(), message: z.string() });
export const okResponse = z.object({ ok: z.literal(true) });
export const healthResponse = z.object({
  ok: z.boolean(),
  restic: z.string().nullable(),
  pgDump: z.string().nullable(),
});

export const errorResponse = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
