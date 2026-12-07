import { z } from "zod";

/** API 에러 코드. 값은 클라이언트와 공유하는 안정 계약이다. */
export const ErrorCode = {
  BadRequest: "BAD_REQUEST",
  ValidationFailed: "VALIDATION_FAILED",
  Unauthorized: "UNAUTHORIZED",
  Forbidden: "FORBIDDEN",
  ReauthRequired: "REAUTH_REQUIRED",
  NotFound: "NOT_FOUND",
  Conflict: "CONFLICT",
  RateLimited: "RATE_LIMITED",
  SetupRequired: "SETUP_REQUIRED",
  SetupLocked: "SETUP_LOCKED",
  Internal: "INTERNAL",
  Unavailable: "UNAVAILABLE",
  /** LLM 월 예산을 넘어 호출을 막았다 (T6.9) */
  BudgetExceeded: "BUDGET_EXCEEDED",
  /** 이 용도의 LLM 모델이 설정되지 않았다 */
  LlmNotConfigured: "LLM_NOT_CONFIGURED",
  /** 유지보수 모드 (전체 복원 중, 14단계) */
  Maintenance: "MAINTENANCE",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export const errorCodeSchema = z.enum(ErrorCode);

export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 429 | 500 | 503;

export const ERROR_STATUS: Record<ErrorCode, ErrorStatus> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  REAUTH_REQUIRED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  SETUP_REQUIRED: 409,
  SETUP_LOCKED: 410,
  INTERNAL: 500,
  UNAVAILABLE: 503,
  BUDGET_EXCEEDED: 429,
  LLM_NOT_CONFIGURED: 409,
  MAINTENANCE: 503,
};

/** 모든 API 에러 응답의 형식: `{ error: { code, message } }` */
export const apiErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

export function errorBody(code: ErrorCode, message: string): ApiErrorBody {
  return { error: { code, message } };
}

/** 서버 코드에서 던지는 애플리케이션 에러. message는 클라이언트에 그대로 노출되므로 시크릿을 넣지 않는다. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: ErrorStatus;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_STATUS[code];
  }

  toBody(): ApiErrorBody {
    return errorBody(this.code, this.message);
  }
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return apiErrorSchema.safeParse(value).success;
}
