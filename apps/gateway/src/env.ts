import { DEFAULT_MAIL_ENDPOINTS, type MailEndpoints } from "@desk/module-sdk/server";
import type { ServerEndpoint } from "@desk/shared";
import { z } from "zod";
import { DEFAULT_OAUTH_ENDPOINTS, type OAuthEndpoints } from "./accounts/oauth.ts";
import { parseCidr } from "./security/ip.ts";

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

const optionalUrl = optionalString.pipe(z.url({ protocol: /^https?$/ }).optional());

/** `tls://imap.example.com:993` → `{ host, port, security }` (E2E 목 메일 서버용) */
export function parseMailEndpoint(v: string): ServerEndpoint | null {
  const m = /^(tls|starttls|plain):\/\/([A-Za-z0-9.-]{1,253}):(\d{1,5})$/.exec(v);
  if (m === null) return null;
  const port = Number(m[3]);
  if (port < 1 || port > 65535) return null;
  const security = m[1] === "plain" ? "none" : m[1] === "tls" ? "tls" : "starttls";
  return { host: m[2] ?? "", port, security };
}

const optionalMailEndpoint = optionalString.pipe(
  z
    .string()
    .refine(
      (v) => parseMailEndpoint(v) !== null,
      "tls|starttls|plain://host:port 형식이어야 합니다",
    )
    .optional(),
);

const originSchema = z
  .url({ protocol: /^https?$/ })
  .refine((v) => {
    const u = new URL(v);
    return u.pathname === "/" && u.search === "" && u.hash === "" && u.username === "";
  }, "PUBLIC_ORIGIN은 경로 없이 scheme://host[:port] 형식이어야 합니다")
  .transform((v) => new URL(v).origin);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    PUBLIC_ORIGIN: optionalString.pipe(originSchema.optional()),
    TLS_CERT: optionalString,
    TLS_KEY: optionalString,
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "postgres:// URL이어야 합니다"),
    CONFIG_DIR: z.string().default("/config"),
    DATA_DIR: z.string().default("/data"),
    /** 썸네일 등 지워도 되는 캐시 */
    CACHE_DIR: z.string().default("/cache"),
    /** 11단계: 버전 저장소 (파일 볼륨 밖, ADR 046). 비우면 `<DATA_DIR>/versions` */
    VERSIONS_DIR: optionalString,
    WEB_DIST_DIR: optionalString,
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    /** 마스터 키 (base64/hex 32바이트). 없으면 MASTER_KEY_FILE → CONFIG_DIR/master.key 순서 */
    MASTER_KEY: optionalString,
    MASTER_KEY_FILE: optionalString,
    /** 리버스 프록시 뒤에 있을 때 X-Forwarded-* 헤더를 신뢰한다 */
    TRUST_PROXY: z
      .enum(["true", "false", "1", "0", ""])
      .default("false")
      .transform((v) => v === "true" || v === "1"),
    /** 쉼표로 구분한 CIDR. 설정 화면 값보다 우선한다 (잠겼을 때 복구용) */
    IP_ALLOWLIST: optionalString.pipe(
      z
        .string()
        .transform((v) =>
          v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        )
        .refine(
          (list) => list.every((e) => parseCidr(e) !== null),
          "CIDR 목록 형식이 올바르지 않습니다",
        )
        .optional(),
    ),
    /** 자동 설치용으로 설정 토큰을 미리 정한다 (24자 이상) */
    DESK_SETUP_TOKEN: optionalString.pipe(z.string().min(24, "24자 이상이어야 합니다").optional()),
    /** VAPID subject (mailto: 또는 https:) */
    PUSH_SUBJECT: optionalString.pipe(
      z
        .string()
        .regex(/^(mailto:|https:\/\/)/, "mailto: 또는 https:// 로 시작해야 합니다")
        .optional(),
    ),
    /** 내부 Radicale 주소 (3단계, ADR 020). 비우면 /dav와 로컬 캘린더/연락처가 꺼진다 */
    RADICALE_URL: optionalString.pipe(z.url({ protocol: /^https?$/ }).optional()),
    // OAuth/외부 API 주소. 운영에서는 비워 둔다 (기본값이 실제 Google/Microsoft). E2E 목 서버용
    OAUTH_GOOGLE_AUTH_URL: optionalUrl,
    OAUTH_GOOGLE_TOKEN_URL: optionalUrl,
    OAUTH_GOOGLE_USERINFO_URL: optionalUrl,
    OAUTH_MICROSOFT_LOGIN_BASE: optionalUrl,
    OAUTH_MICROSOFT_TOKEN_BASE: optionalUrl,
    GOOGLE_API_BASE: optionalUrl,
    GOOGLE_PEOPLE_API_BASE: optionalUrl,
    MICROSOFT_GRAPH_BASE: optionalUrl,
    // 메일 서버 주소 (4단계, ADR 023). 운영에서는 비워 둔다. 형식: `tls|starttls|plain://host:port`
    GOOGLE_IMAP: optionalMailEndpoint,
    GOOGLE_SMTP: optionalMailEndpoint,
    MICROSOFT_IMAP: optionalMailEndpoint,
    MICROSOFT_SMTP: optionalMailEndpoint,
    /** Mailgun API 주소 (두 지역 모두 이 주소로 보낸다) */
    MAILGUN_API_BASE: optionalUrl,
    MAILGUN_SMTP: optionalMailEndpoint,
    // 5단계: 검색 엔진 (ADR 027). 비우면 인덱스 없이 메일/연락처 직접 검색만 된다
    MEILI_URL: optionalUrl,
    /** Meilisearch 컨테이너와 공유하는 키 파일 (compose가 정한다) */
    MEILI_KEY_FILE: optionalString,
    /** 직접 운영하는 Meilisearch의 마스터 키. 비우면 최초 기동 때 만들어 암호화 저장한다 */
    MEILI_MASTER_KEY: optionalString.pipe(z.string().min(16, "16자 이상이어야 합니다").optional()),
    // 6단계: 에이전트 장기 메모리 (ADR 036). 비우면 메모리 기능이 꺼진다
    HINDSIGHT_URL: optionalUrl,
    /** hindsight 컨테이너와 공유하는 토큰 디렉터리 (llm.token, api.key) */
    MEMORY_KEYS_DIR: optionalString,
    /** 내부 LLM 프록시 포트 (memory 네트워크 전용, 공개하지 않는다) */
    LLM_PROXY_PORT: z.coerce.number().int().min(1).max(65535).default(8090),
    /** 내부 LLM 프록시를 부를 수 있는 컨테이너 호스트명 (비우면 토큰만 확인) */
    LLM_PROXY_ALLOWED_HOST: optionalString,
    // 6단계: 문서 실행기 (ADR 033). 비우면 Office/PDF 도구가 꺼진다
    DOCRUNNER_URL: optionalUrl,
    DOCRUNNER_TOKEN_FILE: optionalString,
    DOCRUNNER_SCRATCH_DIR: z.string().default("/scratch"),
    // 에이전트 웹 검색 (ADR 061). 직접 운영 SearXNG 주소. 비우면 searxng 백엔드를 쓸 수 없다
    SEARXNG_URL: optionalUrl,
    // 7단계: terminal (ADR 038). 비우면 터미널, 에이전트 터미널 도구, stdio MCP가 꺼진다
    TERMINAL_URL: optionalUrl,
    /** terminal 컨테이너와 공유하는 내부 토큰 파일 */
    TERMINAL_TOKEN_FILE: optionalString,
    /** terminal 서비스가 stdio MCP 실행 정보를 묻는 내부 콜백 포트 (terminal 네트워크 전용, 공개하지 않는다) */
    TERMINAL_CALLBACK_PORT: z.coerce.number().int().min(1).max(65535).default(8091),
    /** 내부 콜백을 부를 수 있는 컨테이너 호스트명 (비우면 토큰만 확인) */
    TERMINAL_ALLOWED_HOST: optionalString,
    // 7단계: monitor (ADR 039). 읽기 전용 docker-socket-proxy 주소. 비우면 컨테이너 정보가 꺼진다
    DOCKER_PROXY_URL: optionalUrl,
    /** 보여 줄 compose 프로젝트 이름 (com.docker.compose.project 라벨) */
    MONITOR_COMPOSE_PROJECT: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
      .default("desk-station"),
    // 8단계: 폰 연결 (ADR 040). kdeconnect 브리지 주소 (tailscale 컨테이너 네트워크 경유). 비우면 기능이 꺼진다
    KDECONNECT_URL: optionalUrl,
    /** kdeconnect 컨테이너와 공유하는 내부 토큰 파일 */
    KDECONNECT_TOKEN_FILE: optionalString,
    /** kdeconnect가 받은 파일을 두는 inbox 볼륨 (gateway가 파일 볼륨으로 옮긴다) */
    KDECONNECT_INBOX_DIR: optionalString,
    // 14단계: 전체 백업 (ADR 054). 비우면 백업/복원 기능이 꺼진다
    BACKUP_URL: optionalUrl,
    /** backup 컨테이너와 공유하는 내부 토큰 파일 */
    BACKUP_TOKEN_FILE: optionalString,
    /** backup 컨테이너와 공유하는 staging 볼륨 (복원/내보내기 결과, 업로드한 아카이브) */
    BACKUP_STAGING_DIR: z.string().default("/backup-staging"),
    /** 설치 마법사 "백업에서 복원" 아카이브 업로드 상한 (GB) */
    BACKUP_UPLOAD_MAX_GB: z.coerce.number().min(1).max(10_000).default(50),
    /** 전체 복원 때 gateway가 내용을 바꾸는 볼륨 (compose가 마운트한다). 비우면 그 볼륨은 CLI로만 복원 */
    DAV_DATA_DIR: optionalString,
    TERMINAL_HOME_DIR: optionalString,
    KDECONNECT_STATE_DIR: optionalString,
    // 14단계: 업그레이드 (ADR 055)
    /** 마이그레이션 전 DB 덤프 위치 (`pre-migrate-<이전>-<다음>.dump`) */
    DB_DUMPS_DIR: z.string().default("/data/db-dumps"),
    /** 마이그레이션 전 덤프 (끄면 롤백 수단이 없다. 개발/테스트에서만) */
    PRE_MIGRATE_DUMP: z
      .enum(["true", "false", "1", "0", ""])
      .default("true")
      .transform((v) => v !== "false" && v !== "0"),
    PRE_MIGRATE_KEEP: z.coerce.number().int().min(1).max(50).default(3),
    /** 새 버전 확인용 GitHub 저장소 (`owner/repo`) */
    DESK_RELEASE_REPO: optionalString.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
        .optional(),
    ),
    /** E2E 전용: 목 LLM/MCP 서버처럼 내부 호스트명을 허용한다 (쉼표 구분). 운영에서는 비워 둔다 */
    LLM_ALLOW_INTERNAL_HOSTS: optionalString.pipe(
      z
        .string()
        .transform((v) =>
          v
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        )
        .optional(),
    ),
  })
  .refine((e) => (e.TLS_CERT === undefined) === (e.TLS_KEY === undefined), {
    message: "TLS_CERT와 TLS_KEY는 함께 설정해야 합니다",
    path: ["TLS_CERT"],
  });

export type Env = z.infer<typeof envSchema>;

export function oauthEndpointsFromEnv(env: Env): OAuthEndpoints {
  const d = DEFAULT_OAUTH_ENDPOINTS;
  return {
    googleAuthUrl: env.OAUTH_GOOGLE_AUTH_URL ?? d.googleAuthUrl,
    googleTokenUrl: env.OAUTH_GOOGLE_TOKEN_URL ?? d.googleTokenUrl,
    googleUserinfoUrl: env.OAUTH_GOOGLE_USERINFO_URL ?? d.googleUserinfoUrl,
    microsoftLoginBase: env.OAUTH_MICROSOFT_LOGIN_BASE ?? d.microsoftLoginBase,
    ...(env.OAUTH_MICROSOFT_TOKEN_BASE === undefined
      ? {}
      : { microsoftTokenBase: env.OAUTH_MICROSOFT_TOKEN_BASE }),
    googleApi: env.GOOGLE_API_BASE ?? d.googleApi,
    googlePeopleApi: env.GOOGLE_PEOPLE_API_BASE ?? d.googlePeopleApi,
    microsoftGraph: env.MICROSOFT_GRAPH_BASE ?? d.microsoftGraph,
    mail: mailEndpointsFromEnv(env),
  };
}

function mailEndpointsFromEnv(env: Env): MailEndpoints {
  const d = DEFAULT_MAIL_ENDPOINTS;
  const ep = (v: string | undefined, fallback: ServerEndpoint) =>
    (v === undefined ? null : parseMailEndpoint(v)) ?? fallback;
  const mailgunSmtp = env.MAILGUN_SMTP === undefined ? null : parseMailEndpoint(env.MAILGUN_SMTP);
  return {
    google: { imap: ep(env.GOOGLE_IMAP, d.google.imap), smtp: ep(env.GOOGLE_SMTP, d.google.smtp) },
    microsoft: {
      imap: ep(env.MICROSOFT_IMAP, d.microsoft.imap),
      smtp: ep(env.MICROSOFT_SMTP, d.microsoft.smtp),
    },
    mailgunApi:
      env.MAILGUN_API_BASE === undefined
        ? d.mailgunApi
        : { us: env.MAILGUN_API_BASE, eu: env.MAILGUN_API_BASE },
    mailgunSmtp: mailgunSmtp === null ? d.mailgunSmtp : { us: mailgunSmtp, eu: mailgunSmtp },
  };
}

export class EnvError extends Error {
  override name = "EnvError";
}

/** 환경변수를 검증한다. 에러 메시지에는 키 이름만 넣고 값은 넣지 않는다. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new EnvError(`환경변수 설정이 올바르지 않습니다:\n${lines.join("\n")}`);
  }
  return result.data;
}
