import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { closeReason, mergeEnv } from "./mcp-bridge.ts";
import { parseProcStat } from "./proc.ts";
import type { McpSpec } from "./protocol.ts";
import type { PtyLike, SpawnPty } from "./pty.ts";
import { createTerminalServer, type TerminalServerOptions } from "./server.ts";

const TOKEN = "t".repeat(43);
const node = process.execPath;

// 가짜 pty: 입력을 그대로 돌려주고 "exit"을 받으면 끝난다
const fakePty: SpawnPty = (o) => {
  const data: Array<(d: string) => void> = [];
  const exit: Array<(e: { exitCode: number }) => void> = [];
  const p: PtyLike = {
    onData: (cb) => data.push(cb),
    onExit: (cb) => exit.push(cb),
    write: (d) => {
      if (d === "exit\r") for (const cb of exit) cb({ exitCode: 0 });
      else for (const cb of data) cb(`echo:${d}`);
    },
    resize: (c, r) => {
      for (const cb of data) cb(`size:${c}x${r}`);
    },
    kill: () => undefined,
  };
  queueMicrotask(() => {
    for (const cb of data) cb(`hello ${o.cols}x${o.rows} ${o.env["HOME"] ?? ""}`);
  });
  return p;
};

// 줄 단위 JSON-RPC 에코 서버 (환경변수 확인용)
const MCP_SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const m = JSON.parse(l);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {
    method: m.method, secret: process.env.MOCK_SECRET ?? null, preload: process.env.LD_PRELOAD ?? null,
  } }) + "\\n");
});`;

const servers: Array<{ close: () => void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(over: Partial<TerminalServerOptions> = {}) {
  const specs = new Map<string, McpSpec>([
    [
      "11111111-1111-4111-8111-111111111111",
      {
        command: node,
        args: ["-e", MCP_SERVER],
        env: { MOCK_SECRET: "s3cret", LD_PRELOAD: "/tmp/evil.so" },
      },
    ],
  ]);
  const t = createTerminalServer({
    token: TOKEN,
    home: process.cwd(),
    spawnPty: fakePty,
    fetchMcpSpec: (id) => Promise.resolve(specs.get(id) ?? null),
    env: { PATH: process.env["PATH"] ?? "", HOME: process.cwd() },
    shell: (cmd) => [node, ["-e", cmd]],
    ...over,
  });
  t.server.listen(0, "127.0.0.1");
  await once(t.server, "listening");
  servers.push({ close: () => t.server.close() });
  const port = (t.server.address() as AddressInfo).port;
  return { ...t, http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}` };
}

const auth = { authorization: `Bearer ${TOKEN}` };

async function exec(base: string, body: unknown, headers: Record<string, string> = auth) {
  const res = await fetch(`${base}/exec`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function connect(url: string, headers: Record<string, string> = auth) {
  const ws = new WebSocket(url, { headers });
  const messages: string[] = [];
  ws.on("message", (d: Buffer) => messages.push(d.toString("utf8")));
  return { ws, messages };
}

async function rejected(url: string, headers: Record<string, string> = auth): Promise<number> {
  const ws = new WebSocket(url, { headers });
  ws.on("error", () => undefined);
  const [req, res] = (await once(ws, "unexpected-response")) as [
    { destroy: () => void },
    { statusCode: number },
  ];
  req.destroy();
  return res.statusCode;
}

async function until(fn: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("terminal 서비스 인증 🔒", () => {
  it("health는 토큰 없이, 나머지는 토큰이 맞아야 한다", async () => {
    const t = await start();
    expect((await fetch(`${t.http}/health`)).status).toBe(200);
    expect((await exec(t.http, { kind: "shell", command: "1" }, {})).status).toBe(401);
    expect(
      (await exec(t.http, { kind: "shell", command: "1" }, { authorization: "Bearer nope" }))
        .status,
    ).toBe(401);
    expect(await rejected(`${t.ws}/pty`, {})).toBe(401);
    expect(await rejected(`${t.ws}/pty`, { authorization: `Bearer ${"x".repeat(43)}` })).toBe(401);
    expect(await rejected(`${t.ws}/mcp?server=11111111-1111-4111-8111-111111111111`, {})).toBe(401);
  });
});

describe("exec (에이전트 터미널 도구)", () => {
  it("명령 한 줄을 실행하고 종료 코드와 출력을 돌려준다", async () => {
    const t = await start();
    const r = await exec(t.http, {
      kind: "shell",
      command: "console.log('hi ' + (6*7)); console.error('warn'); process.exit(3)",
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ exitCode: 3, stdout: "hi 42\n", stderr: "warn\n" });
  });

  it("시간 제한을 넘기면 종료한다", async () => {
    const t = await start();
    const r = await exec(t.http, {
      kind: "shell",
      command: "setInterval(() => {}, 1000)",
      timeoutSec: 1,
    });
    expect(r.body["timedOut"]).toBe(true);
  });

  it("스킬 스크립트: 번들을 임시 폴더에 풀어 실행하고 끝나면 지운다", async () => {
    const t = await start();
    const script = `const fs=require("fs");console.log(JSON.stringify({args:process.argv.slice(2),ref:fs.readFileSync(process.env.SKILL_DIR+"/references/a.md","utf8")}))`;
    const r = await exec(t.http, {
      kind: "script",
      skill: "demo-skill",
      files: [
        { path: "SKILL.md", data: Buffer.from("---\nname: demo-skill\n---\n").toString("base64") },
        { path: "references/a.md", data: Buffer.from("참고").toString("base64") },
        { path: "scripts/run.js", data: Buffer.from(script).toString("base64") },
      ],
      script: "scripts/run.js",
      args: ["--x", "한글 인자"],
    });
    expect(r.status).toBe(200);
    expect(JSON.parse(String(r.body["stdout"]))).toEqual({
      args: ["--x", "한글 인자"],
      ref: "참고",
    });
  });

  it("번들 경로 탈출과 scripts/ 밖 실행은 거부한다 🔒", async () => {
    const t = await start();
    const data = Buffer.from("console.log(1)").toString("base64");
    for (const body of [
      { kind: "script", skill: "s", files: [{ path: "../x.js", data }], script: "scripts/x.js" },
      { kind: "script", skill: "s", files: [{ path: "/etc/x.js", data }], script: "scripts/x.js" },
      { kind: "script", skill: "s", files: [{ path: "a\\..\\x", data }], script: "scripts/x.js" },
      { kind: "script", skill: "s", files: [{ path: "SKILL.md", data }], script: "SKILL.md" },
      { kind: "script", skill: "../s", files: [{ path: "a", data }], script: "scripts/a" },
    ]) {
      expect((await exec(t.http, body)).status).toBe(400);
    }
    // 번들에 없는 스크립트
    const missing = await exec(t.http, {
      kind: "script",
      skill: "s",
      files: [{ path: "SKILL.md", data }],
      script: "scripts/none.js",
    });
    expect(missing.status).toBe(400);
  });
});

describe("pty", () => {
  it("입력/리사이즈를 전달하고 출력을 JSON 프레임으로 돌려준다", async () => {
    const t = await start();
    const { ws, messages } = connect(`${t.ws}/pty?cols=100&rows=30`);
    await once(ws, "open");
    await until(() => messages.some((m) => m.includes("hello 100x30")));
    ws.send(JSON.stringify({ type: "input", data: "ls\r" }));
    ws.send("not json");
    ws.send(JSON.stringify({ type: "input", data: 1 }));
    ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    await until(() => messages.some((m) => m.includes("size:120x40")));
    expect(messages.some((m) => m.includes("echo:ls\\r"))).toBe(true);
    ws.send(JSON.stringify({ type: "input", data: "exit\r" }));
    await once(ws, "close");
    expect(messages.at(-1)).toBe(JSON.stringify({ type: "exit", code: 0 }));
    await until(() => t.stats().pty === 0);
  });

  it("동시 세션 수를 넘기면 429", async () => {
    const t = await start({ limits: { maxPty: 1 } });
    const { ws } = connect(`${t.ws}/pty`);
    await once(ws, "open");
    expect(await rejected(`${t.ws}/pty`)).toBe(429);
    ws.close();
    await until(() => t.stats().pty === 0);
  });
});

describe("MCP stdio 브리지 🔒", () => {
  it("등록된 서버만 실행하고, 줄 단위로 메시지를 잇고, 환경변수 시크릿을 넣는다", async () => {
    const t = await start();
    const { ws, messages } = connect(`${t.ws}/mcp?server=11111111-1111-4111-8111-111111111111`);
    await once(ws, "open");
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    // 줄바꿈이 든 프레임은 프레이밍을 깨므로 버린다
    ws.send('{"jsonrpc":"2.0",\n"id":2,"method":"x"}');
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }));
    await until(() => messages.length >= 2);
    const replies = messages.map((m) => JSON.parse(m) as { id: number; result: unknown });
    expect(replies.map((r) => r.id)).toEqual([1, 3]);
    expect(replies[0]?.result).toEqual({ method: "tools/list", secret: "s3cret", preload: null });
    ws.close();
    await until(() => t.stats().mcp === 0);
  });

  it("모르는 서버 ID는 404, 형식이 틀리면 400", async () => {
    const t = await start();
    expect(await rejected(`${t.ws}/mcp?server=22222222-2222-4222-8222-222222222222`)).toBe(404);
    expect(await rejected(`${t.ws}/mcp?server=../../bin/sh`)).toBe(400);
    expect(await rejected(`${t.ws}/mcp`)).toBe(400);
  });

  it("서버 프로세스가 끝나면 WS를 닫는다", async () => {
    const t = await start({
      fetchMcpSpec: () =>
        Promise.resolve({ command: node, args: ["-e", "process.exit(2)"], env: {} }),
    });
    const { ws } = connect(`${t.ws}/mcp?server=11111111-1111-4111-8111-111111111111`);
    const [code] = (await once(ws, "close")) as [number];
    expect(code).toBe(4000);
    await until(() => t.stats().mcp === 0);
  });

  it("실행할 수 없는 명령이면 WS를 닫는다", async () => {
    const t = await start({
      fetchMcpSpec: () =>
        Promise.resolve({ command: "definitely-not-a-command-xyz", args: [], env: {} }),
    });
    const { ws } = connect(`${t.ws}/mcp?server=11111111-1111-4111-8111-111111111111`);
    const [code] = (await once(ws, "close")) as [number];
    expect(code).toBe(4000);
    await until(() => t.stats().mcp === 0);
  });
});

describe("도우미", () => {
  it("mergeEnv는 동적 링커/런타임 주입 변수를 버린다", () => {
    const env = mergeEnv({ PATH: "/bin" }, { LD_PRELOAD: "x", node_options: "y", OK: "1" }, "/h");
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", OK: "1" });
  });

  it("closeReason은 123바이트를 넘지 않는다", () => {
    expect(Buffer.byteLength(closeReason("가".repeat(100)))).toBeLessThanOrEqual(123);
  });

  it("parseProcStat은 이름에 공백/괄호가 있어도 pgrp와 rss를 읽는다", () => {
    const line =
      "1234 (node (x) y) S 1 1200 1200 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 11 0 100 1000000 2560 18446744073709551615";
    expect(parseProcStat(line)).toEqual({ pgrp: 1200, rssPages: 2560 });
  });
});
