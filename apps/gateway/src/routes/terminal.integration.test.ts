import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { serverModule as agentModule } from "@desk/module-agent/server";
import { serverModule as terminalModule } from "@desk/module-terminal/server";
import type { McpServerInfo } from "@desk/shared";
import { serve, type ServerType } from "@hono/node-server";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createAppWithWs } from "../app.ts";
import type { DockerClient } from "../monitor/docker.ts";
import { startFakeTerminal, type FakeTerminal } from "../test/fake-terminal.ts";
import {
  completeSetup,
  createHarness,
  ORIGIN,
  type Client,
  type Harness,
} from "../test/harness.ts";

// 7단계 통합 테스트 🔒: 터미널 세션(재인증 → 티켓 → WS, Origin/티켓/세션 검사), stdio MCP 등록, 에이전트 터미널 도구, monitor API

const dockerFake: DockerClient = {
  version: () => Promise.resolve("29.8.2"),
  info: () => Promise.resolve({ total: 1, running: 1 }),
  containers: () =>
    Promise.resolve([
      {
        id: "a".repeat(64),
        name: "desk-station-gateway-1",
        service: "gateway",
        image: "gw",
        state: "running",
        status: "Up (healthy)",
        health: "healthy",
        createdAt: 1,
      },
    ]),
  stats: () => Promise.resolve({ cpuPercent: 1.5, memUsage: 100, memLimit: 1000 }),
  inspect: () =>
    Promise.resolve({ name: "desk-station-gateway-1", tty: false, project: "desk-station" }),
  logs: () => Promise.resolve([{ stream: "stdout", text: "hello" }]),
  volumes: () => Promise.resolve([{ name: "files-data", size: 1234 }]),
};

async function status(sock: WebSocket): Promise<number> {
  const [req, res] = (await once(sock, "unexpected-response")) as [
    { destroy: () => void },
    { statusCode: number },
  ];
  req.destroy();
  return res.statusCode;
}
describe.skipIf(TEST_DATABASE_URL === undefined)("terminal / monitor", () => {
  let h: Harness;
  let client: Client;
  let fake: FakeTerminal;
  let server: ServerType;
  let port: number;

  beforeEach(async () => {
    fake = await startFakeTerminal();
    h = await createHarness({
      modules: [agentModule, terminalModule],
      terminalClient: fake.client,
      dockerClient: dockerFake,
    });
    ({ client } = await completeSetup(h));
    const { app, injectWebSocket } = createAppWithWs({
      version: "test",
      logger: pino({ level: "silent" }),
      core: h.core,
      checks: {},
    });
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    injectWebSocket(server);
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    h.core.terminal.closeAll();
    await new Promise<void>((r) => server.close(() => r()));
    await fake.close();
    await h.close();
  });

  const cookie = () => [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  const reauth = (on: boolean) =>
    h.core.db.update(schema.sessions).set({ reauthAt: on ? new Date() : null });

  function ws(ticket: string, headers: Record<string, string> = {}) {
    const sock = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws?ticket=${ticket}`, {
      headers: { host: "localhost:8080", origin: ORIGIN, cookie: cookie(), ...headers },
    });
    sock.on("error", () => undefined);
    return sock;
  }

  async function newTicket(body: Record<string, unknown> = {}) {
    const r = await client.json<{ ticket: string }>("POST", "/api/terminal/sessions", {
      cols: 80,
      rows: 24,
      ...body,
    });
    expect(r.status).toBe(200);
    return r.body.ticket;
  }

  it("세션 시작은 재인증이 필요하고, WS는 쿠키 세션 + 같은 출처 + 1회용 티켓이 있어야 열린다", async () => {
    await reauth(false);
    const denied = await client.json<{ error: { code: string } }>(
      "POST",
      "/api/terminal/sessions",
      {},
    );
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("REAUTH_REQUIRED");
    await reauth(true);

    // 다른 출처 (CSWSH)
    expect(await status(ws(await newTicket(), { origin: "https://evil.example.com" }))).toBe(403);
    // 티켓 없음 / 형식 오류
    expect(await status(ws(""))).toBe(401);
    expect(await status(ws("x".repeat(43)))).toBe(401);
    // 쿠키 없음
    expect(await status(ws(await newTicket(), { cookie: "" }))).toBe(401);

    const t = await newTicket({ run: "echo hi" });
    const sock = ws(t);
    const msgs: string[] = [];
    sock.on("message", (d: Buffer) => msgs.push(d.toString("utf8")));
    await once(sock, "open");
    sock.send(JSON.stringify({ type: "input", data: "pwd\r" }));
    await expect.poll(() => msgs.join("")).toContain("echo:pwd");
    expect(fake.ptyInputs).toEqual(["echo hi\r", "pwd\r"]);
    // 같은 티켓으로 다시는 못 연다
    expect(await status(ws(t))).toBe(401);
    sock.close();
    await expect.poll(() => h.core.terminal.activeCount()).toBe(0);

    const audit = await client.json<{ items: Array<{ action: string; target: string | null }> }>(
      "GET",
      "/api/audit?limit=50",
    );
    const actions = audit.body.items.map((a) => a.action);
    expect(actions).toContain("terminal.session.start");
    expect(actions).toContain("terminal.session.end");
    expect(audit.body.items.find((a) => a.action === "terminal.run")?.target).toBe("echo hi");
  });

  it("다른 로그인 세션이 받은 티켓은 쓸 수 없다", async () => {
    await reauth(true);
    const t = await newTicket();
    const other = h.client();
    await other.json("POST", "/api/auth/login/password", {
      password: "correct horse battery staple",
    });
    const otherCookie = [...other.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    expect(otherCookie).not.toBe("");
    expect(await status(ws(t, { cookie: otherCookie }))).toBe(401);
  });

  it("설정에서 끄면 새 세션과 에이전트 터미널 도구가 막힌다", async () => {
    await reauth(true);
    const tools = await client.json<{ items: Array<{ name: string; risk: string }> }>(
      "GET",
      "/api/agent/tools",
    );
    expect(tools.body.items.find((t) => t.name === "terminal_run")?.risk).toBe("destructive");
    await h.core.settings.save("terminal", { enabled: false }, {});
    const r = await client.json("POST", "/api/terminal/sessions", {});
    expect(r.status).toBe(403);
    const after = await client.json<{ items: Array<{ name: string }> }>("GET", "/api/agent/tools");
    expect(after.body.items.some((t) => t.name === "terminal_run")).toBe(false);
  });

  it("stdio MCP: 재인증 후 등록, terminal 브리지로 도구 목록을 받고, 환경변수 값은 응답에 없다", async () => {
    await reauth(true);
    const bad = await client.json("POST", "/api/agent/mcp", {
      name: "나쁜",
      slug: "bad",
      transport: "stdio",
      command: "node",
      env: { LD_PRELOAD: "/tmp/x.so" },
    });
    expect(bad.status).toBe(400);
    const r = await client.json<{ id: string; server: McpServerInfo }>("POST", "/api/agent/mcp", {
      name: "로컬",
      slug: "local",
      transport: "stdio",
      command: "node",
      args: ["/opt/mcp/server.mjs"],
      env: { API_TOKEN: "stdio-secret-value" },
    });
    expect(r.status).toBe(200);
    expect(r.body.server).toMatchObject({
      transport: "stdio",
      command: "node",
      args: ["/opt/mcp/server.mjs"],
      status: "pending",
      secretNames: ["API_TOKEN"],
    });
    expect(r.body.server.pending?.map((t) => t.name)).toEqual(["echo"]);
    expect(JSON.stringify(r.body)).not.toContain("stdio-secret-value");
    expect(fake.mcpServers).toContain(r.body.id);
    // 내부 콜백이 돌려줄 실행 정보 (terminal만, 토큰 확인 후)
    expect(await h.core.mcp.stdioSpec(r.body.id)).toEqual({
      command: "node",
      args: ["/opt/mcp/server.mjs"],
      env: { API_TOKEN: "stdio-secret-value" },
    });
    await client.json("PUT", `/api/agent/mcp/${r.body.id}/enabled`, { enabled: false });
    expect(await h.core.mcp.stdioSpec(r.body.id)).toBeNull();
  });

  it("monitor: 개요/컨테이너, 로그는 재인증 + 감사 로그", async () => {
    const o = await client.json<{ docker: { running: number }; modules: Record<string, unknown> }>(
      "GET",
      "/api/monitor/overview",
    );
    expect(o.status).toBe(200);
    expect(o.body.docker.running).toBe(1);
    expect(o.body.modules["terminal"]).toEqual({ status: "ok" });
    const c = await client.json<{ items: Array<{ service: string; cpuPercent: number }> }>(
      "GET",
      "/api/monitor/containers",
    );
    expect(c.body.items[0]).toMatchObject({ service: "gateway", cpuPercent: 1.5 });
    await reauth(false);
    const id = "a".repeat(64);
    expect((await client.json("GET", `/api/monitor/containers/${id}/logs`)).status).toBe(403);
    await reauth(true);
    const logs = await client.json<{ lines: Array<{ text: string }> }>(
      "GET",
      `/api/monitor/containers/${id}/logs`,
    );
    expect(logs.body.lines[0]?.text).toBe("hello");
    expect((await client.json("GET", "/api/monitor/containers/zzz/logs")).status).toBe(400);
  });
});
