import { createApp } from "@desk/gateway/app";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { createApiClient, fetchHealth } from "./client.ts";

describe("hc<AppType> 클라이언트", () => {
  it("gateway의 /api/health를 타입 안전하게 호출한다", async () => {
    const app = createApp({
      version: "1.2.3",
      logger: pino({ level: "silent" }),
      checks: { db: () => Promise.resolve(true) },
    });
    const client = createApiClient("http://local", (input, init) =>
      Promise.resolve(app.fetch(new Request(input, init))),
    );
    const health = await fetchHealth(client);
    expect(health.status).toBe("ok");
    expect(health.version).toBe("1.2.3");
  });
});
