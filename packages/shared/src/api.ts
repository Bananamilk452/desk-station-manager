import { z } from "zod";

// gateway ↔ 웹 사이의 응답/요청 스키마. 웹은 응답을 이 스키마로 검증하고, gateway는 요청을 검증한다.

export const LOGIN_POLICIES = ["passkey_or_password", "password_and_passkey"] as const;
export const loginPolicySchema = z.enum(LOGIN_POLICIES);
export type LoginPolicy = z.infer<typeof loginPolicySchema>;

export const SUPPORTED_LOCALES = ["ko", "en"] as const;

/** 스포트라이트 단축키로 고를 수 있는 값 (T5.13, react-hotkeys-hook 형식). 기본은 앞의 둘 */
export const SPOTLIGHT_HOTKEYS = [
  "ctrl+k",
  "alt+space",
  "meta+k",
  "ctrl+space",
  "ctrl+shift+f",
] as const;
export type SpotlightHotkey = (typeof SPOTLIGHT_HOTKEYS)[number];
export const DEFAULT_SPOTLIGHT_HOTKEYS: SpotlightHotkey[] = ["ctrl+k", "alt+space"];

/** 셸 선택 (T13.2, ADR 052). auto는 화면 폭/터치로 고른다 */
export const SHELL_MODES = ["auto", "desktop", "mobile"] as const;
export type ShellMode = (typeof SHELL_MODES)[number];
/** 모바일 하단 내비게이션 기본 고정 앱 (SPEC 7.15.1). `home`은 대시보드 */
export const DEFAULT_MOBILE_PINNED = ["home", "mail", "tasks", "notes"] as const;
export const MOBILE_HOME_ID = "home";

export const DEVICE_ID_HEADER = "x-desk-device";
export const deviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const iso = z.string();

export const systemStatusSchema = z.object({
  installed: z.boolean(),
  version: z.string(),
  /** 현재 연결이 HTTPS인가 */
  https: z.boolean(),
  /** HTTPS 또는 localhost (패스키/푸시 사용 가능) */
  secureContext: z.boolean(),
  publicOrigin: z.string().nullable(),
  loginPolicy: loginPolicySchema.nullable(),
  passkeyAvailable: z.boolean(),
  /** 유지보수 모드 (전체 복원 중, 14단계). 켜져 있으면 웹은 안내 화면만 보여 준다 */
  maintenance: z
    .object({
      reason: z.enum(["restore", "restore_interrupted"]),
      since: z.string(),
      message: z.string(),
    })
    .nullable()
    .default(null),
  /** 직전 복원 결과 안내 (복원 후 첫 로그인 화면용) */
  restoreNotice: z
    .object({ at: z.string(), fromVersion: z.string(), originChanged: z.boolean() })
    .nullable()
    .default(null),
});
export type SystemStatus = z.infer<typeof systemStatusSchema>;

export const httpsCheckSchema = z.object({
  https: z.boolean(),
  secureContext: z.boolean(),
  selfOrigin: z.string(),
  publicOrigin: z.string().nullable(),
  publicOriginIsHttps: z.boolean().nullable(),
  matchesPublicOrigin: z.boolean().nullable(),
  envPublicOrigin: z.string().nullable(),
});
export type HttpsCheck = z.infer<typeof httpsCheckSchema>;

export const setupStateSchema = z.object({
  basics: z.object({
    locale: z.string(),
    timezone: z.string(),
    publicOrigin: z.string().nullable(),
  }),
  passwordSet: z.boolean(),
  passkeyCount: z.number(),
  recoveryIssued: z.boolean(),
  httpsCheck: httpsCheckSchema,
  masterKey: z.object({ source: z.string(), path: z.string().nullable() }),
  /** "백업에서 복원"을 쓸 수 있는가 (backup 서비스 연결, 14단계) */
  restoreAvailable: z.boolean().default(false),
});
export type SetupState = z.infer<typeof setupStateSchema>;

export const recoveryCodesSchema = z.object({ codes: z.array(z.string()) });

export const loginResultSchema = z.object({
  status: z.enum(["ok", "passkey_required"]),
});

export const meSchema = z.object({
  session: z.object({
    id: z.string(),
    createdAt: iso,
    method: z.string(),
    reauthValidUntil: iso.nullable(),
  }),
  owner: z.object({
    displayName: z.string(),
    locale: z.string(),
    timezone: z.string(),
    loginPolicy: loginPolicySchema,
    publicOrigin: z.string().nullable(),
  }),
  passkeyCount: z.number(),
  secureContext: z.boolean(),
});
export type Me = z.infer<typeof meSchema>;

export const reauthMethodsSchema = z.object({
  passkey: z.boolean(),
  password: z.boolean(),
  validForSec: z.number(),
});

export const sessionItemSchema = z.object({
  id: z.string(),
  createdAt: iso,
  lastSeenAt: iso,
  expiresAt: iso,
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  method: z.string(),
  current: z.boolean(),
});
export const sessionListSchema = z.object({ items: z.array(sessionItemSchema) });
export type SessionItem = z.infer<typeof sessionItemSchema>;

export const passkeyItemSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  createdAt: iso,
  lastUsedAt: iso.nullable(),
  deviceType: z.string().nullable(),
  backedUp: z.boolean().nullable(),
  rpId: z.string().nullable(),
});
export const passkeyListSchema = z.object({
  items: z.array(passkeyItemSchema),
  currentRpId: z.string(),
});
export type PasskeyItem = z.infer<typeof passkeyItemSchema>;

export const auditItemSchema = z.object({
  id: z.number(),
  at: iso,
  action: z.string(),
  success: z.boolean(),
  target: z.string().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()).nullable(),
});
export const auditListSchema = z.object({
  items: z.array(auditItemSchema),
  nextCursor: z.string().nullable(),
});
export type AuditItem = z.infer<typeof auditItemSchema>;

export const settingsResponseSchema = z.object({
  moduleId: z.string(),
  scope: z.enum(["system", "device"]),
  values: z.record(z.string(), z.unknown()),
  /** 시크릿 필드: 저장되어 있는지만 알려준다 */
  secrets: z.record(z.string(), z.boolean()),
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

export const notificationSeveritySchema = z.enum(["info", "success", "warning", "error"]);
export const notificationChannelSchema = z.enum(["auto", "toast", "push", "both"]);

export const notificationItemSchema = z.object({
  id: z.string(),
  category: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  link: z.string().nullable(),
  actions: z.array(z.object({ id: z.string(), title: z.string() })).nullable(),
  severity: notificationSeveritySchema,
  tag: z.string().nullable(),
  count: z.number(),
  readAt: iso.nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type NotificationItem = z.infer<typeof notificationItemSchema>;

export const notificationListSchema = z.object({
  items: z.array(notificationItemSchema),
  unreadCount: z.number(),
  nextCursor: z.string().nullable(),
});

/** SSE `notification` 이벤트 데이터 */
export const notificationEventSchema = z.object({
  notification: notificationItemSchema,
  toast: z.boolean(),
});

export const notificationPrefsSchema = z.object({
  alwaysBoth: z.boolean(),
  categories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      moduleId: z.string(),
      moduleName: z.string(),
      description: z.string().nullable(),
      enabled: z.boolean(),
      channel: notificationChannelSchema,
      defaultEnabled: z.boolean(),
      defaultChannel: notificationChannelSchema,
    }),
  ),
});
export type NotificationPrefs = z.infer<typeof notificationPrefsSchema>;

export const pushSubscriptionItemSchema = z.object({
  id: z.string(),
  deviceLabel: z.string().nullable(),
  userAgent: z.string().nullable(),
  createdAt: iso,
  lastSuccessAt: iso.nullable(),
  lastFailureAt: iso.nullable(),
  endpointHost: z.string(),
});
export const pushSubscriptionListSchema = z.object({
  items: z.array(pushSubscriptionItemSchema),
  publicKey: z.string(),
});
