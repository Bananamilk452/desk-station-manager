import { zValidator } from "@hono/zod-validator";
import { AppError, ErrorCode } from "@desk/shared";
import type { ValidationTargets } from "hono";
import type { z } from "zod";

/** zValidator + 공통 에러 형식. 실패하면 `{ error: { code: "VALIDATION_FAILED", message } }` (입력 값은 메시지에 넣지 않는다) */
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
