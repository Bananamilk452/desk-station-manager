import { AppError, ErrorCode, errorBody, type HealthResponse } from "@desk/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Logger } from "./logger.ts";

export interface AppDeps {
  version: string;
  logger: Logger;
  checks: Record<string, () => Promise<boolean>>;
  startedAt?: number;
}

export function createApp(deps: AppDeps) {
  const startedAt = deps.startedAt ?? Date.now();

  const api = new Hono().get("/health", async (c) => {
    const entries = await Promise.all(
      Object.entries(deps.checks).map(
        async ([name, check]) =>
          [name, (await check().catch(() => false)) ? "ok" : "down"] as const,
      ),
    );
    const checks = Object.fromEntries(entries);
    const allOk = entries.every(([, s]) => s === "ok");
    const body: HealthResponse = {
      status: allOk ? "ok" : "degraded",
      version: deps.version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      checks,
    };
    return c.json(body, allOk ? 200 : 503);
  });

  const app = new Hono().route("/api", api);

  app.notFound((c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json(errorBody(ErrorCode.NotFound, "요청한 API를 찾을 수 없습니다"), 404);
    }
    return c.text("Not Found", 404);
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(err.toBody(), err.status);
    }
    if (err instanceof HTTPException) {
      const code = err.status === 401 ? ErrorCode.Unauthorized : ErrorCode.BadRequest;
      return c.json(errorBody(code, err.message || "잘못된 요청입니다"), err.status);
    }
    deps.logger.error({ err, path: c.req.path }, "unhandled error");
    return c.json(errorBody(ErrorCode.Internal, "내부 오류가 발생했습니다"), 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
/** 프론트의 `hc<AppType>`에서 사용한다. */
export type AppType = App;
