import { pino, type DestinationStream, type Logger } from "pino";
import { redactDeep } from "./core/redact.ts";

// pino의 경로 기반 redact는 알려진 위치를 빠르게 가리고, formatters.log의 redactDeep이
// 이름이 민감한 키와 등록된 시크릿 원문을 전부 가린다 (T1.5).
export const REDACT_PATHS = [
  "password",
  "*.password",
  "token",
  "*.token",
  "secret",
  "*.secret",
  "apiKey",
  "*.apiKey",
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
];

export function createLogger(
  level: string,
  pretty: boolean,
  destination?: DestinationStream,
): Logger {
  const options = {
    level,
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    formatters: {
      log: (object: Record<string, unknown>) => {
        const out = redactDeep(object);
        return out !== null && typeof out === "object" && !Array.isArray(out)
          ? (out as Record<string, unknown>)
          : {};
      },
    },
    hooks: {
      // 메시지 문자열 안의 등록된 시크릿도 가린다.
      logMethod(this: Logger, args: Parameters<Logger["info"]>, method: Logger["info"]) {
        const mapped = args.map((a) => (typeof a === "string" ? redactDeep(a) : a));
        return method.apply(this, mapped as Parameters<Logger["info"]>);
      },
    },
    ...(pretty && destination === undefined
      ? { transport: { target: "pino-pretty", options: { colorize: true } } }
      : {}),
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}

export type { Logger };
