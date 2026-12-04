import { connectMcp } from "@desk/llm/mcp";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry, AuditService } from "../core/audit.ts";
import { wsOriginAllowed } from "../routes/terminal.ts";
import { startFakeTerminal, type FakeTerminal } from "../test/fake-terminal.ts";
import { createTerminalCallback } from "./callback.ts";
import { createTerminalClient } from "./client.ts";
import { createWsMcpTransport } from "./mcp-transport.ts";
import { createTerminalService, sanitizeRunCommand, TICKET_TTL_MS } from "./service.ts";

const logger = pino({ level: "silent" });

function fakeAudit(): AuditService & { entries: AuditEntry[] } {
  const entries: AuditEntry[] = [];
  return {
    entries,
    record: (e) => {
      entries.push(e);
      return Promise.resolve();
    },
    list: () => Promise.resolve({ items: [], nextCursor: null }),
  };
}

async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
}

let fake: FakeTerminal | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});

const make = (over: { settings?: Record<string, unknown>; now?: () => number } = {}) =>
  createTerminalService({
    client: {
      health: () => Promise.resolve(true),
      exec: () => Promise.reject(new Error("no")),
      openPty: () => {
        throw new Error("no");
      },
      openMcp: () => {
        throw new Error("no");
      },
    },
    settings: () => Promise.resolve(over.settings ?? {}),
    audit: fakeAudit(),
    logger,
    sessionAlive: () => Promise.resolve(true),
    ...(over.now === undefined ? {} : { now: over.now }),
  });

describe("터미널 티켓 🔒", () => {
  it("1회용이고 발급한 로그인 세션에서만 쓸 수 있다", async () => {
    const t = make();
    const a = await t.issueTicket("s1", { cols: 80, rows: 24 });
    expect(t.consumeTicket(a.ticket, "s2")).toBeNull();
    // 다른 세션이 시도하면 그 티켓은 사라진다
    expect(t.consumeTicket(a.ticket, "s1")).toBeNull();
    const b = await t.issueTicket("s1", { cols: 80, rows: 24 });
    expect(t.consumeTicket(b.ticket, "s1")).toMatchObject({ sessionId: "s1", cols: 80 });
    expect(t.consumeTicket(b.ticket, "s1")).toBeNull();
    expect(t.consumeTicket("nope", "s1")).toBeNull();
  });

  it("60초가 지나면 만료된다", async () => {
    let now = 1_000_000;
    const t = make({ now: () => now });
    const a = await t.issueTicket("s1", { cols: 80, rows: 24 });
    now += TICKET_TTL_MS + 1;
    expect(t.consumeTicket(a.ticket, "s1")).toBeNull();
  });

  it("동시 세션 수와 꺼짐 설정을 지킨다", async () => {
    const t = make({ settings: { maxSessions: 1 } });
    await t.issueTicket("s1", { cols: 80, rows: 24 });
    await expect(t.issueTicket("s1", { cols: 80, rows: 24 })).rejects.toThrow(/1개까지/);
    const off = make({ settings: { enabled: false } });
    await expect(off.issueTicket("s1", { cols: 80, rows: 24 })).rejects.toThrow(/꺼져/);
  });

  it("터미널 서비스가 없으면 발급하지 않는다", async () => {
    const t = createTerminalService({
      client: null,
      settings: () => Promise.resolve({}),
      audit: fakeAudit(),
      logger,
      sessionAlive: () => Promise.resolve(true),
    });
    await expect(t.issueTicket("s1", { cols: 80, rows: 24 })).rejects.toThrow(/구성되지/);
  });

  it("스포트라이트 명령은 한 줄로 만든다 (줄바꿈으로 여러 명령을 끼워 넣지 못하게)", () => {
    expect(sanitizeRunCommand("  ls -la\r\nrm -rf ~ \u001b[A ")).toBe("ls -la rm -rf ~ [A");
  });
});

describe("WS Origin 검사 (CSWSH) 🔒", () => {
  it("자기 출처만 허용한다", () => {
    const allowed = ["http://localhost:8080", "https://desk.example.com"];
    expect(wsOriginAllowed("http://localhost:8080", allowed)).toBe(true);
    expect(wsOriginAllowed("https://desk.example.com", allowed)).toBe(true);
    expect(wsOriginAllowed("https://evil.example.com", allowed)).toBe(false);
    expect(wsOriginAllowed("http://localhost:8081", allowed)).toBe(false);
    expect(wsOriginAllowed(undefined, allowed)).toBe(false);
    expect(wsOriginAllowed("null", allowed)).toBe(false);
    expect(wsOriginAllowed("not a url", allowed)).toBe(false);
  });
});

describe("세션 중계", () => {
  it("입력을 검증해 넘기고, 스포트라이트 명령을 입력하고, 감사 로그를 남긴다", async () => {
    fake = await startFakeTerminal();
    const audit = fakeAudit();
    const t = createTerminalService({
      client: fake.client,
      settings: () => Promise.resolve({}),
      audit,
      logger,
      sessionAlive: () => Promise.resolve(true),
    });
    const issued = await t.issueTicket("s1", { cols: 100, rows: 30, run: "echo hi\nwhoami" });
    const ticket = t.consumeTicket(issued.ticket, "s1");
    expect(ticket?.run).toBe("echo hi whoami");
    const sent: string[] = [];
    let closed = false;
    const h = t.attach(ticket!, {
      send: (s) => sent.push(s),
      close: () => {
        closed = true;
      },
    });
    h.onMessage(JSON.stringify({ type: "input", data: "ls\r" }));
    h.onMessage(JSON.stringify({ type: "input", data: 123 }));
    h.onMessage("garbage");
    await until(() => fake!.ptyInputs.length >= 2);
    expect(fake.ptyInputs).toEqual(["echo hi whoami\r", "ls\r"]);
    await until(() => sent.some((s) => s.includes("echo:ls")));
    expect(t.activeCount()).toBe(1);
    h.onMessage(JSON.stringify({ type: "input", data: "exit\r" }));
    await until(() => closed);
    expect(t.activeCount()).toBe(0);
    const actions = audit.entries.map((e) => e.action);
    expect(actions).toEqual(["terminal.run", "terminal.session.start", "terminal.session.end"]);
    // 키 입력 원문은 남기지 않는다
    expect(JSON.stringify(audit.entries)).not.toContain("ls\\r");
  });

  it("로그인 세션이 끝나면 터미널도 닫는다", async () => {
    fake = await startFakeTerminal();
    let alive = true;
    const t = createTerminalService({
      client: fake.client,
      settings: () => Promise.resolve({}),
      audit: fakeAudit(),
      logger,
      sessionAlive: () => Promise.resolve(alive),
    });
    const issued = await t.issueTicket("s1", { cols: 80, rows: 24 });
    let closed = false;
    const sent: string[] = [];
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      t.attach(t.consumeTicket(issued.ticket, "s1")!, {
        send: (s) => sent.push(s),
        close: () => {
          closed = true;
        },
      });
      alive = false;
      await vi.advanceTimersByTimeAsync(31_000);
    } finally {
      vi.useRealTimers();
    }
    await until(() => closed);
    expect(sent.some((s) => s.includes("로그아웃"))).toBe(true);
  });
});

describe("stdio MCP transport (R17 확인)", () => {
  it("사용자 정의 transport로 WS 브리지 너머의 서버와 initialize → tools/list → tools/call", async () => {
    fake = await startFakeTerminal();
    const client = fake.client;
    const sid = "11111111-1111-4111-8111-111111111111";
    const conn = await connectMcp({
      transport: "custom",
      impl: createWsMcpTransport(() => client.openMcp(sid)),
    });
    const tools = await conn.listTools();
    expect(tools.map((x) => x.name)).toEqual(["echo"]);
    const r = await conn.callTool("echo", { text: "안녕" });
    expect(JSON.stringify(r)).toContain(`stdio echo(${sid}): 안녕`);
    await conn.close();
    expect(fake.mcpServers).toEqual([sid]);
  });

  it("브리지가 거부하면 연결 오류", async () => {
    fake = await startFakeTerminal();
    const bad = startFakeTerminalClientWithWrongToken(fake.url);
    await expect(
      connectMcp({ transport: "custom", impl: createWsMcpTransport(() => bad.openMcp("x")) }),
    ).rejects.toThrow(/./);
  });
});

function startFakeTerminalClientWithWrongToken(url: string) {
  return createTerminalClient({ url, token: () => "wrong" });
}

describe("내부 콜백 🔒", () => {
  const spec = { command: "npx", args: ["-y", "server"], env: { TOKEN: "secret-value" } };
  const app = (allowRemote?: (ip: string | null) => Promise<boolean>) =>
    createTerminalCallback({
      token: () => "c".repeat(43),
      stdioSpec: (id) =>
        Promise.resolve(id === "11111111-1111-4111-8111-111111111111" ? spec : null),
      logger,
      ...(allowRemote === undefined ? {} : { allowRemote }),
    });
  const get = (a: ReturnType<typeof app>, path: string, token?: string) =>
    a.request(path, {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });

  it("토큰이 맞아야 등록된 stdio 서버 실행 정보를 준다", async () => {
    const a = app();
    const path = "/internal/terminal/mcp/11111111-1111-4111-8111-111111111111";
    expect((await get(a, path)).status).toBe(401);
    expect((await get(a, path, "x".repeat(43))).status).toBe(401);
    const ok = await get(a, path, "c".repeat(43));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(spec);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(
      (await get(a, "/internal/terminal/mcp/22222222-2222-4222-8222-222222222222", "c".repeat(43)))
        .status,
    ).toBe(404);
    expect((await get(a, "/internal/terminal/mcp/..%2F..", "c".repeat(43))).status).toBe(404);
  });

  it("허용한 컨테이너가 아니면 토큰이 맞아도 403", async () => {
    const a = app(() => Promise.resolve(false));
    const r = await get(
      a,
      "/internal/terminal/mcp/11111111-1111-4111-8111-111111111111",
      "c".repeat(43),
    );
    expect(r.status).toBe(403);
  });
});
