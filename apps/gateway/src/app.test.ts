import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";

const logger = pino({ level: "silent" });

describe("gateway app", () => {
  it("/api/health는 모든 검사가 정상이면 200", async () => {
    const app = createApp({ version: "test", logger, checks: { db: () => Promise.resolve(true) } });
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "ok", version: "test", checks: { db: "ok" } });
  });

  it("검사 실패(예외 포함) 시 503 degraded", async () => {
    const app = createApp({
      version: "test",
      logger,
      checks: { db: () => Promise.resolve(false), queue: () => Promise.reject(new Error("x")) },
    });
    const res = await app.request("/api/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      status: "degraded",
      checks: { db: "down", queue: "down" },
    });
  });

  it("없는 API는 표준 에러 형식으로 404", async () => {
    const app = createApp({ version: "test", logger, checks: {} });
    const res = await app.request("/api/nope");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: { code: "UNAVAILABLE", message: expect.any(String) },
    });
  });
});
