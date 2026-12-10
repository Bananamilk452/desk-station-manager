import { readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { mcpSpec, type McpSpec } from "./protocol.ts";
import type { SpawnPty } from "./pty.ts";
import { createTerminalServer } from "./server.ts";

// terminal 서비스 진입점 (T7.1). gateway가 내부 토큰 파일을 쓸 때까지 기다렸다가 시작한다.

const envSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(7681),
  TERMINAL_TOKEN_FILE: z.string().min(1),
  /** gateway 내부 콜백 (stdio MCP 실행 정보 조회) */
  GATEWAY_INTERNAL_URL: z.url({ protocol: /^https?$/ }).default("http://gateway:8091"),
  TERMINAL_HOME: z.string().optional(),
  TERMINAL_SHELL: z.string().default("/bin/bash"),
  MAX_PTY: z.coerce.number().int().min(1).max(64).default(8),
  MAX_MCP: z.coerce.number().int().min(0).max(64).default(8),
  MAX_EXEC: z.coerce.number().int().min(1).max(32).default(4),
  MCP_MAX_RSS_MB: z.coerce.number().int().min(64).max(65_536).default(1024),
  MCP_IDLE_MIN: z.coerce.number().int().min(1).max(1440).default(10),
});

function log(obj: Record<string, unknown>, msg: string) {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), msg, ...obj })}\n`);
}

async function waitToken(file: string): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      const t = (await readFile(file, "utf8")).trim();
      if (t.length >= 32) return t;
    } catch {
      // 아직 없다
    }
    if (i % 30 === 0) log({ file }, "waiting for gateway token");
    await sleep(1000);
  }
}

async function main() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // 값은 쓰지 않고 키 이름만 쓴다
    console.error(`환경변수 오류: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
    process.exit(1);
  }
  const env = parsed.data;
  const home = env.TERMINAL_HOME ?? homedir();
  const token = await waitToken(env.TERMINAL_TOKEN_FILE);
  const pty = await import("node-pty");

  // 셸/자식 프로세스 환경: 서비스 설정 값(토큰 파일 경로 등)은 넘기지 않는다
  const childEnv: Record<string, string> = {
    HOME: home,
    USER: userInfo().username,
    SHELL: env.TERMINAL_SHELL,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LANG: process.env["LANG"] ?? "C.UTF-8",
  };
  for (const k of ["PATH", "TZ", "NPM_CONFIG_PREFIX", "NPM_CONFIG_CACHE", "PIP_USER", "EDITOR"]) {
    const v = process.env[k];
    if (v !== undefined) childEnv[k] = v;
  }

  const spawnPty: SpawnPty = (o) =>
    pty.spawn(env.TERMINAL_SHELL, ["-l"], {
      name: "xterm-256color",
      cols: o.cols,
      rows: o.rows,
      cwd: o.cwd,
      env: o.env,
    });

  const base = env.GATEWAY_INTERNAL_URL.replace(/\/+$/, "");
  const fetchMcpSpec = async (id: string): Promise<McpSpec | null> => {
    const res = await fetch(`${base}/internal/terminal/mcp/${id}`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`gateway ${res.status}`);
    return mcpSpec.parse(await res.json());
  };

  const { server } = createTerminalServer({
    token,
    home,
    spawnPty,
    fetchMcpSpec,
    env: childEnv,
    limits: {
      maxPty: env.MAX_PTY,
      maxMcp: env.MAX_MCP,
      maxExec: env.MAX_EXEC,
      mcpMaxRssBytes: env.MCP_MAX_RSS_MB * 1024 * 1024,
      mcpIdleMs: env.MCP_IDLE_MIN * 60_000,
    },
    log,
  });
  server.listen(env.PORT, env.HOST, () => log({ port: env.PORT, home }, "terminal listening"));
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main().catch((err: unknown) => {
  console.error("terminal failed to start", err instanceof Error ? err.message : err);
  process.exit(1);
});
