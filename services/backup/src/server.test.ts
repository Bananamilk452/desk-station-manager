import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ops } from "./ops.ts";
import { OpError } from "./ops.ts";
import { bearerOk, createBackupServer } from "./server.ts";

// backup 서비스 내부 API (T14.2) 🔒: 토큰 없이는 아무것도 못 하고, 오류 메시지에 요청 값(자격증명)을 넣지 않는다

const TOKEN = "t".repeat(40);
const calls: string[] = [];
const ops = {
  status: () => {
    calls.push("status");
    return Promise.resolve({ state: "ok", message: "ok" });
  },
  backup: (_req: unknown, emit: (e: unknown) => void) => {
    emit({ type: "phase", phase: "dump", message: "x" });
    return Promise.reject(new OpError("WRONG_PASSWORD", "백업 암호가 맞지 않습니다", 403));
  },
} as unknown as Ops;

let base = "";
const server = createBackupServer({
  token: TOKEN,
  ops,
  health: () => Promise.resolve({ ok: true }),
  log: () => undefined,
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

const repo = {
  kind: "s3",
  endpoint: "http://s3:9000",
  bucket: "desk",
  accessKeyId: "AK",
  secretAccessKey: "SECRET-VALUE-123",
};

describe("backup 서비스 API", () => {
  it("상수 시간 Bearer 비교", () => {
    expect(bearerOk(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerOk(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerOk(undefined, TOKEN)).toBe(false);
    expect(bearerOk(TOKEN, TOKEN)).toBe(false);
  });

  it("토큰이 없거나 틀리면 401, 작업을 부르지 않는다", async () => {
    const r1 = await fetch(`${base}/v1/repo/status`, { method: "POST", body: "{}" });
    const r2 = await fetch(`${base}/v1/repo/status`, {
      method: "POST",
      headers: { authorization: "Bearer nope" },
      body: "{}",
    });
    expect([r1.status, r2.status]).toEqual([401, 401]);
    expect(calls).toEqual([]);
  });

  it("상태 확인은 토큰 없이 된다", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("형식 오류는 400, 메시지에 값 대신 경로만", async () => {
    const r = await fetch(`${base}/v1/repo/status`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ repo: { ...repo, bucket: "BAD BUCKET" }, password: "pw" }),
    });
    expect(r.status).toBe(400);
    const text = await r.text();
    expect(text).not.toContain("SECRET-VALUE-123");
    expect(text).not.toContain("BAD BUCKET");
  });

  it("올바른 요청은 작업을 부른다", async () => {
    const r = await fetch(`${base}/v1/repo/status`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ repo, password: "password-123" }),
    });
    expect(r.status).toBe(200);
    expect(calls).toEqual(["status"]);
  });

  it("백업 스트림은 실패를 error 이벤트로 끝낸다", async () => {
    const r = await fetch(`${base}/v1/backup`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        repo,
        password: "password-123",
        sources: ["files"],
        manifest: {
          format: 1,
          app: "desk-station",
          appVersion: "0.14.0",
          migration: { count: 1, last: "0000_x" },
          createdAt: "2026-12-08T00:00:00Z",
          publicOrigin: null,
          masterKey: { source: "config-file", fingerprint: "0123456789abcdef" },
        },
      }),
    });
    const lines = (await r.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string });
    expect(lines.map((l) => l.type)).toEqual(["phase", "error"]);
  });
});
