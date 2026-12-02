import { z } from "zod";
import { parseCidr } from "./security/ip.ts";

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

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
  })
  .refine((e) => (e.TLS_CERT === undefined) === (e.TLS_KEY === undefined), {
    message: "TLS_CERT와 TLS_KEY는 함께 설정해야 합니다",
    path: ["TLS_CERT"],
  });

export type Env = z.infer<typeof envSchema>;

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
