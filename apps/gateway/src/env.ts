import { z } from "zod";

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
    WEB_DIST_DIR: optionalString,
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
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
