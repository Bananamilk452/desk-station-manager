import { describe, expect, it } from "vitest";
import { AppError, ERROR_STATUS, ErrorCode, errorBody, isApiErrorBody } from "./errors.ts";

describe("errors", () => {
  it("모든 에러 코드에 HTTP 상태가 있다", () => {
    for (const code of Object.values(ErrorCode)) {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    }
  });

  it("errorBody는 { error: { code, message } } 형식이다", () => {
    expect(errorBody(ErrorCode.NotFound, "없음")).toEqual({
      error: { code: "NOT_FOUND", message: "없음" },
    });
  });

  it("AppError는 상태와 본문을 만든다", () => {
    const err = new AppError(ErrorCode.Unauthorized, "로그인 필요");
    expect(err.status).toBe(401);
    expect(isApiErrorBody(err.toBody())).toBe(true);
  });

  it("알 수 없는 코드는 형식 검증에 실패한다", () => {
    expect(isApiErrorBody({ error: { code: "NOPE", message: "x" } })).toBe(false);
  });
});
