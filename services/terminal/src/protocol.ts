import { z } from "zod";

// terminal 서비스 프로토콜 (ADR 038). gateway만 내부 토큰으로 부른다.
// - WS /pty      : 대화형 셸. 메시지는 JSON 텍스트 프레임 (아래 스키마)
// - WS /mcp      : MCP stdio 브리지. 프레임 하나 = JSON-RPC 메시지 하나 (stdio는 줄 단위)
// - POST /exec   : 에이전트 터미널 도구(명령 한 줄, 스킬 스크립트). 결과를 JSON으로 돌려준다

export const MAX_INPUT_CHARS = 64 * 1024;

export const ptyClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string().max(MAX_INPUT_CHARS) }),
  z.object({
    type: z.literal("resize"),
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(1).max(500),
  }),
]);
export type PtyClientMessage = z.infer<typeof ptyClientMessage>;

export type PtyServerMessage =
  | { type: "output"; data: string }
  | { type: "exit"; code: number | null; reason?: string };

export const ptyQuery = z.object({
  cols: z.coerce.number().int().min(2).max(1000).default(80),
  rows: z.coerce.number().int().min(1).max(500).default(24),
});

/** 스킬 번들 안 상대 경로: `SKILL.md`, `scripts/a.py` … (`..`/절대 경로/백슬래시/제어 문자 거부) */
export const relPath = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (p) =>
      // oxlint-disable-next-line no-control-regex
      !/[\\\u0000-\u001f]/.test(p) &&
      !p.startsWith("/") &&
      p.split("/").every((s) => s !== "" && s !== "." && s !== ".."),
    "경로 형식 오류",
  );

export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

export const execRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("shell"),
    command: z.string().min(1).max(8000),
    timeoutSec: z.number().int().min(1).max(600).default(60),
  }),
  z.object({
    kind: z.literal("script"),
    skill: z.string().max(64).regex(SKILL_NAME),
    /** 스킬 디렉터리 전체 (gateway가 검증해서 보낸다). data는 base64 */
    files: z
      .array(z.object({ path: relPath, data: z.base64() }))
      .min(1)
      .max(300),
    script: relPath.refine((p) => p.startsWith("scripts/"), "scripts/ 아래 파일만"),
    args: z.array(z.string().max(2000)).max(32).default([]),
    timeoutSec: z.number().int().min(1).max(600).default(120),
  }),
]);
export type ExecRequest = z.infer<typeof execRequest>;

export interface ExecResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}

/** gateway가 돌려주는 stdio MCP 서버 실행 정보 (DB 등록값) */
export const mcpSpec = z.object({
  command: z
    .string()
    .min(1)
    .max(256)
    // oxlint-disable-next-line no-control-regex
    .refine((c) => !/[\u0000-\u001f]/.test(c), "명령 형식 오류"),
  args: z.array(z.string().max(2000)).max(32),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.string().max(16_384)),
});
export type McpSpec = z.infer<typeof mcpSpec>;

export const SERVER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** MCP 서버에 넘기지 않는 환경변수 (동적 링커/런타임 주입) */
export const BLOCKED_ENV = new Set(["LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "NODE_OPTIONS"]);
