import { z } from "zod";

// 연결된 계정 (SPEC 7.3, T3.1, ADR 017). gateway ↔ 웹, gateway ↔ 모듈이 함께 쓰는 형식이다.
// 시크릿(토큰, 패스워드, API 키)은 이 형식에 들어가지 않는다.

export const ACCOUNT_KINDS = ["google", "microsoft", "imap", "dav", "mailgun"] as const;
export const accountKindSchema = z.enum(ACCOUNT_KINDS);
export type AccountKind = z.infer<typeof accountKindSchema>;

export const OAUTH_PROVIDERS = ["google", "microsoft"] as const;
export const oauthProviderSchema = z.enum(OAUTH_PROVIDERS);
export type OAuthProvider = z.infer<typeof oauthProviderSchema>;

/** 계정이 다른 모듈에 제공하는 기능 */
export const ACCOUNT_SERVICES = ["mail", "send", "calendar", "contacts"] as const;
export const accountServiceSchema = z.enum(ACCOUNT_SERVICES);
export type AccountServiceName = z.infer<typeof accountServiceSchema>;

export const ACCOUNT_STATUSES = ["ok", "reauth", "error"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/, "호스트 이름 형식이 올바르지 않습니다");
const port = z.number().int().min(1).max(65535);
export const mailSecuritySchema = z.enum(["tls", "starttls", "none"]);
export type MailSecurity = z.infer<typeof mailSecuritySchema>;

export const serverEndpointSchema = z.object({ host, port, security: mailSecuritySchema });
export type ServerEndpoint = z.infer<typeof serverEndpointSchema>;

const username = z.string().trim().min(1).max(320);
const httpsUrl = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine((v) => !/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(v), {
    message: "URL에 자격증명을 넣지 마세요",
  });

/** 종류별 공개 설정 (DB `connected_accounts.config`) */
export const imapConfigSchema = z.object({
  username,
  imap: serverEndpointSchema,
  smtp: serverEndpointSchema.nullable(),
});
export const davConfigSchema = z.object({
  username,
  url: httpsUrl,
  calendar: z.boolean(),
  contacts: z.boolean(),
});
export const mailgunConfigSchema = z.object({
  domain: z
    .string()
    .trim()
    .min(3)
    .max(253)
    .regex(/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/, "도메인 형식이 올바르지 않습니다"),
  region: z.enum(["us", "eu"]),
  method: z.enum(["api", "smtp"]),
  /** SMTP 방식의 로그인 이름 (보통 postmaster@도메인) */
  smtpUsername: z.string().trim().max(320).nullable(),
});
export const oauthConfigSchema = z.object({ email: z.string().max(320) });

export type ImapConfig = z.infer<typeof imapConfigSchema>;
export type DavConfig = z.infer<typeof davConfigSchema>;
export type MailgunConfig = z.infer<typeof mailgunConfigSchema>;

export const accountInfoSchema = z.object({
  id: z.string(),
  kind: accountKindSchema,
  label: z.string(),
  /** 이메일 주소 또는 로그인 이름 */
  identity: z.string().nullable(),
  services: z.array(accountServiceSchema),
  status: z.enum(ACCOUNT_STATUSES),
  lastError: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AccountInfo = z.infer<typeof accountInfoSchema>;

/** 자격증명 계정의 입력 (POST /api/accounts, PATCH /api/accounts/:id) */
const label = z.string().trim().min(1).max(80);
const secret = z.string().min(1).max(4096);

export const credentialAccountInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("imap"),
    label,
    config: imapConfigSchema,
    password: secret,
    /** 비우면 IMAP 패스워드를 SMTP에도 쓴다 */
    smtpPassword: secret.optional(),
  }),
  z.object({ kind: z.literal("dav"), label, config: davConfigSchema, password: secret }),
  z.object({ kind: z.literal("mailgun"), label, config: mailgunConfigSchema, secret }),
]);
export type CredentialAccountInput = z.infer<typeof credentialAccountInputSchema>;

/** 모듈이 `ctx.accounts.getCredentials()`로 받는 값 */
export type AccountCredentials =
  | { kind: "imap"; username: string; password: string; smtpPassword: string }
  | { kind: "dav"; username: string; password: string }
  | { kind: "mailgun"; secret: string };

export const oauthClientStatusSchema = z.object({
  provider: oauthProviderSchema,
  configured: z.boolean(),
  clientId: z.string().nullable(),
  /** Microsoft 테넌트 (`common`, `consumers`, `organizations` 또는 테넌트 ID) */
  tenant: z.string().nullable(),
  redirectUri: z.string().nullable(),
});
export type OAuthClientStatus = z.infer<typeof oauthClientStatusSchema>;

export const accountsOverviewSchema = z.object({
  items: z.array(accountInfoSchema),
  oauth: z.object({
    /** OAuth를 쓸 수 있는가 (공개 주소가 HTTPS 또는 localhost) */
    available: z.boolean(),
    reason: z.string().nullable(),
    redirectUri: z.string().nullable(),
    clients: z.array(oauthClientStatusSchema),
  }),
});
export type AccountsOverview = z.infer<typeof accountsOverviewSchema>;

export const connectionTestResultSchema = z.object({
  ok: z.boolean(),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), message: z.string().nullable() })),
});
export type ConnectionTestResult = z.infer<typeof connectionTestResultSchema>;

/** 앱 비밀번호 (DAV 전용, T3.12) */
export const davPasswordSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type DavPassword = z.infer<typeof davPasswordSchema>;

export const davOverviewSchema = z.object({
  username: z.string(),
  /** 폰에 넣을 주소 (공개 주소 기준). 공개 주소가 없으면 null */
  url: z.string().nullable(),
  available: z.boolean(),
  items: z.array(davPasswordSchema),
});
export type DavOverview = z.infer<typeof davOverviewSchema>;
