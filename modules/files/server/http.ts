import { zValidator } from "@hono/zod-validator";
import { AppError, ErrorCode, errorBody } from "@desk/shared";
import type { Context, ValidationTargets } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { PathError } from "../shared/paths.ts";
import { errorText } from "./tasks.ts";
import { UploadError } from "./uploads.ts";

// 모듈 Hono 앱 공통: 검증, 에러 형식 `{ error: { code, message } }` (SPEC 5.1)

export function validate<T extends z.ZodType, Target extends keyof ValidationTargets>(
  target: Target,
  schema: T,
) {
  return zValidator(target, schema, (result) => {
    if (!result.success) {
      const message = result.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.map(String).join(".") || target}: ${i.message}`)
        .join("; ");
      throw new AppError(ErrorCode.ValidationFailed, message);
    }
  });
}

export function toAppError(err: unknown): AppError | null {
  if (err instanceof AppError) return err;
  if (err instanceof PathError) {
    const code =
      err.code === "NOT_FOUND"
        ? ErrorCode.NotFound
        : err.code === "INVALID"
          ? ErrorCode.ValidationFailed
          : ErrorCode.Forbidden;
    return new AppError(code, err.message);
  }
  if (err instanceof UploadError) {
    const code =
      err.status === 404
        ? ErrorCode.NotFound
        : err.status === 409
          ? ErrorCode.Conflict
          : ErrorCode.BadRequest;
    return new AppError(code, err.message);
  }
  if (err instanceof Error && "code" in err && typeof err.code === "string") {
    const map: Record<string, ErrorCode> = {
      ENOENT: ErrorCode.NotFound,
      EEXIST: ErrorCode.Conflict,
      ENOTEMPTY: ErrorCode.Conflict,
      ENOTDIR: ErrorCode.BadRequest,
      EISDIR: ErrorCode.BadRequest,
      EACCES: ErrorCode.Forbidden,
      EPERM: ErrorCode.Forbidden,
      EINVAL: ErrorCode.BadRequest,
    };
    const code = map[err.code];
    if (code !== undefined) return new AppError(code, errorText(err));
  }
  return null;
}

export function onModuleError(log: (err: unknown) => void) {
  return (err: Error, c: Context) => {
    const app = toAppError(err);
    if (app !== null) return c.json(app.toBody(), app.status);
    if (err instanceof HTTPException) {
      return c.json(errorBody(ErrorCode.BadRequest, "잘못된 요청입니다"), err.status);
    }
    log(err);
    return c.json(errorBody(ErrorCode.Internal, "내부 오류가 발생했습니다"), 500);
  };
}
