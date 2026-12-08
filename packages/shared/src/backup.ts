import { z } from "zod";

// 전체 백업 + 업그레이드 API (SPEC 7.22, ADR 054, 055). 웹 ↔ gateway

export const BACKUP_TARGET_KINDS = ["s3", "sftp", "local", "rest"] as const;
export type BackupTargetKind = (typeof BACKUP_TARGET_KINDS)[number];

const iso = z.string();
const relPath = z
  .string()
  .trim()
  .max(512)
  // oxlint-disable-next-line no-control-regex
  .regex(/^[^\0-\x1f\x7f\\]*$/, "제어 문자나 역슬래시는 쓸 수 없습니다")
  .refine((p) => !p.split("/").some((s) => s === ".."), "`..`는 쓸 수 없습니다");

/** 저장소 설정 중 화면에 보여도 되는 부분 (자격증명 제외) */
export const backupTargetConfigSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("s3"),
    endpoint: z.url({ protocol: /^https?$/ }),
    bucket: z
      .string()
      .trim()
      .min(3)
      .max(63)
      .regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/, "버킷 이름은 소문자/숫자/점/하이픈"),
    prefix: relPath.default(""),
    region: z
      .string()
      .trim()
      .max(64)
      .regex(/^[a-z0-9-]*$/, "리전 형식 오류")
      .default(""),
    pathStyle: z.boolean().default(true),
    accessKeyId: z.string().trim().min(1).max(256),
  }),
  z.object({
    kind: z.literal("sftp"),
    host: z
      .string()
      .trim()
      .min(1)
      .max(253)
      .regex(/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/, "호스트 이름 형식 오류"),
    port: z.number().int().min(1).max(65535).default(22),
    user: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._@-]+$/, "사용자 이름 형식 오류"),
    path: relPath.min(1),
    knownHosts: z.string().max(16_384).default(""),
  }),
  z.object({
    kind: z.literal("local"),
    /** backup 컨테이너의 로컬 저장소 루트(`BACKUP_LOCAL_DIR` 마운트) 아래 폴더 */
    path: relPath.min(1),
  }),
  z.object({
    kind: z.literal("rest"),
    url: z.url({ protocol: /^https?$/ }),
    username: z.string().max(256).default(""),
  }),
]);
export type BackupTargetConfig = z.infer<typeof backupTargetConfigSchema>;

/** 쓰기 전용 자격증명. 수정 때 비우면 저장된 값을 그대로 쓴다 */
export const backupTargetSecretsSchema = z.object({
  secretAccessKey: z.string().max(512).optional(),
  privateKey: z.string().max(16_384).optional(),
  password: z.string().max(512).optional(),
});

export const backupTargetInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(true),
  config: backupTargetConfigSchema,
  secrets: backupTargetSecretsSchema.default({}),
});
export type BackupTargetInput = z.input<typeof backupTargetInputSchema>;

export const REPO_TEST_STATES = ["ok", "missing", "wrong_password", "locked", "error"] as const;

export const backupTargetSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(BACKUP_TARGET_KINDS),
  config: backupTargetConfigSchema,
  enabled: z.boolean(),
  /** 자격증명 저장 여부 (값은 돌려주지 않는다) */
  secrets: z.object({
    secretAccessKey: z.boolean(),
    privateKey: z.boolean(),
    password: z.boolean(),
  }),
  initializedAt: iso.nullable(),
  lastTestAt: iso.nullable(),
  lastTestState: z.enum(REPO_TEST_STATES).nullable(),
  createdAt: iso,
});
export type BackupTarget = z.infer<typeof backupTargetSchema>;

export const repoTestResultSchema = z.object({
  state: z.enum(REPO_TEST_STATES),
  message: z.string(),
});

export const BACKUP_RUN_KINDS = [
  "backup",
  "forget",
  "check",
  "restore",
  "export",
  "full_restore",
] as const;
export const BACKUP_RUN_TRIGGERS = [
  "schedule",
  "manual",
  "pre_restore",
  "pre_upgrade",
  "cli",
] as const;
export const BACKUP_RUN_STATUSES = ["running", "ok", "failed"] as const;

export const backupRunSchema = z.object({
  id: z.string(),
  targetId: z.string().nullable(),
  targetName: z.string().nullable(),
  kind: z.enum(BACKUP_RUN_KINDS),
  trigger: z.enum(BACKUP_RUN_TRIGGERS),
  status: z.enum(BACKUP_RUN_STATUSES),
  startedAt: iso,
  finishedAt: iso.nullable(),
  snapshotId: z.string().nullable(),
  bytesAdded: z.number().nullable(),
  totalBytes: z.number().nullable(),
  files: z.number().nullable(),
  message: z.string().nullable(),
  /** 진행 중이면 퍼센트 */
  progress: z.number().nullable(),
  /** 내보내기 결과 (다운로드 가능 여부) */
  download: z.object({ name: z.string(), size: z.number() }).nullable(),
});
export type BackupRun = z.infer<typeof backupRunSchema>;

export const backupStatusSchema = z.object({
  /** 저장소 1개 이상 + 백업 암호 설정 */
  configured: z.boolean(),
  passwordSet: z.boolean(),
  /** backup 컨테이너 연결 */
  serviceAvailable: z.boolean(),
  serviceMessage: z.string().nullable(),
  running: backupRunSchema.nullable(),
  lastBackup: backupRunSchema.nullable(),
  lastSuccessAt: iso.nullable(),
  nextRunAt: iso.nullable(),
  /** 마스터 키를 환경변수/Docker secret으로 받으면 백업에 들어가지 않는다 */
  masterKeyInBackup: z.boolean(),
  sources: z.array(z.string()),
});
export type BackupStatus = z.infer<typeof backupStatusSchema>;

export const backupPasswordInputSchema = z.object({
  password: z.string().min(12, "12자 이상").max(1024),
  /** 서버가 없어지면 이 암호가 있어야 복원할 수 있다는 경고를 읽고 따로 보관했다 */
  confirmStored: z.literal(true),
});

export const backupSnapshotSchema = z.object({
  id: z.string(),
  time: iso,
  tags: z.array(z.string()),
  totalBytes: z.number().nullable(),
  totalFiles: z.number().nullable(),
});
export type BackupSnapshot = z.infer<typeof backupSnapshotSchema>;

export const backupLsEntrySchema = z.object({
  name: z.string(),
  type: z.enum(["file", "dir", "symlink", "other"]),
  path: z.string(),
  size: z.number().nullable(),
  mtime: iso.nullable(),
});
export type BackupLsEntry = z.infer<typeof backupLsEntrySchema>;

export const partialRestoreInputSchema = z.object({
  snapshot: z.string().regex(/^[0-9a-f]{8,64}$/),
  paths: z.array(z.string().max(4096).startsWith("/")).min(1).max(200),
  /** restored: `/Restored/<날짜>/` 아래로 (기본), original: 원래 위치 (이름이 겹치면 번호를 붙인다) */
  mode: z.enum(["restored", "original"]).default("restored"),
});

export const exportInputSchema = z.object({
  snapshot: z.string().regex(/^[0-9a-f]{8,64}$/),
  /** download: 내려받기, files: 파일 볼륨 폴더에 저장 */
  destination: z.enum(["download", "files"]).default("download"),
  folder: z.string().max(4096).startsWith("/").default("/Backups"),
});

export const fullRestoreInputSchema = z.object({
  snapshot: z.string().regex(/^[0-9a-f]{8,64}$/),
  /** 복원 전 현재 상태 자동 백업을 건너뛰지 않는다 (저장소가 같으면 같은 곳에) */
  confirm: z.literal("복원"),
});

// ── 복원 (마법사 + 유지보수 모드) ──

export const RESTORE_PHASES = [
  "idle",
  "preparing",
  "pre_backup",
  "maintenance",
  "database",
  "files",
  "finishing",
  "restarting",
  "failed",
] as const;

export const restoreProgressSchema = z.object({
  phase: z.enum(RESTORE_PHASES),
  message: z.string(),
  error: z.string().nullable(),
  startedAt: iso.nullable(),
});
export type RestoreProgress = z.infer<typeof restoreProgressSchema>;

export const archiveSummarySchema = z.object({
  jobId: z.string(),
  appVersion: z.string(),
  createdAt: iso,
  snapshotTime: iso.nullable(),
  publicOrigin: z.string().nullable(),
  sources: z.array(z.string()),
  dbs: z.object({ desk: z.boolean(), hindsight: z.boolean() }),
  size: z.number().nullable(),
  /** 현재 서버와 비교한 결과. ok가 아니면 복원할 수 없다 */
  compat: z.object({
    ok: z.boolean(),
    willMigrate: z.boolean(),
    message: z.string(),
  }),
  masterKey: z.object({ ok: z.boolean(), message: z.string() }),
  originChanged: z.boolean(),
});
export type ArchiveSummary = z.infer<typeof archiveSummarySchema>;

export const setupRestoreRepoInputSchema = z.object({
  config: backupTargetConfigSchema,
  secrets: backupTargetSecretsSchema.default({}),
  password: z.string().min(8).max(1024),
});

// ── 업그레이드 / 새 버전 (ADR 055) ──

export const updateInfoSchema = z.object({
  current: z.string(),
  enabled: z.boolean(),
  latest: z
    .object({
      version: z.string(),
      name: z.string(),
      notes: z.string(),
      url: z.string(),
      publishedAt: iso.nullable(),
    })
    .nullable(),
  updateAvailable: z.boolean(),
  checkedAt: iso.nullable(),
  error: z.string().nullable(),
  /** 최근 업그레이드 기록 (감사 로그 `system.upgrade`) */
  history: z.array(
    z.object({
      at: iso,
      from: z.string().nullable(),
      to: z.string().nullable(),
      success: z.boolean(),
      message: z.string().nullable(),
    }),
  ),
});
export type UpdateInfo = z.infer<typeof updateInfoSchema>;

export const maintenanceSchema = z.object({
  active: z.boolean(),
  reason: z.enum(["restore", "restore_interrupted"]).nullable(),
  since: iso.nullable(),
  progress: restoreProgressSchema.nullable(),
});
export type Maintenance = z.infer<typeof maintenanceSchema>;
