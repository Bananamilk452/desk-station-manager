import { z } from "zod";

// 7단계: terminal(SPEC 7.12, ADR 038)과 monitor(SPEC 7.14, ADR 039) 공용 스키마

export const terminalSettingsSchema = z.object({
  enabled: z.boolean().default(true).meta({
    title: "터미널 사용",
    description: "끄면 새 터미널 세션과 에이전트 터미널 도구가 막힌다",
  }),
  idleMinutes: z.number().int().min(1).max(1440).default(30).meta({
    title: "유휴 타임아웃 (분)",
    description: "입력/출력이 없으면 세션을 닫는다",
  }),
  maxSessions: z.number().int().min(1).max(8).default(3).meta({ title: "동시 세션 수" }),
  agentTools: z.boolean().default(true).meta({
    title: "에이전트 터미널 도구",
    description: "terminal_run, run_skill_script. 호출마다 승인 + 본인 확인이 필요하다",
  }),
});
export type TerminalSettings = z.infer<typeof terminalSettingsSchema>;

export const terminalStatusSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  reachable: z.boolean(),
  active: z.number(),
  maxSessions: z.number(),
  idleMinutes: z.number(),
});
export type TerminalStatus = z.infer<typeof terminalStatusSchema>;

/** 브라우저 ↔ gateway ↔ terminal 서비스 pty 메시지 (JSON 텍스트 프레임) */
export const TERMINAL_MAX_INPUT = 64 * 1024;
export const terminalClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string().max(TERMINAL_MAX_INPUT) }),
  z.object({
    type: z.literal("resize"),
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(1).max(500),
  }),
]);
export type TerminalClientMessage = z.infer<typeof terminalClientMessageSchema>;

export const terminalServerMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("output"), data: z.string() }),
  z.object({
    type: z.literal("exit"),
    code: z.number().nullable(),
    reason: z.string().optional(),
  }),
]);
export type TerminalServerMessage = z.infer<typeof terminalServerMessageSchema>;

/** terminal 서비스 POST /exec 응답 */
export const terminalExecResultSchema = z.object({
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  durationMs: z.number(),
});
export type TerminalExecResult = z.infer<typeof terminalExecResultSchema>;

// ── monitor ──

export const containerInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** compose 서비스 이름 */
  service: z.string().nullable(),
  image: z.string(),
  /** running | exited | restarting | paused | created | dead */
  state: z.string(),
  status: z.string(),
  health: z.enum(["healthy", "unhealthy", "starting"]).nullable(),
  createdAt: z.number(),
  cpuPercent: z.number().nullable(),
  memUsage: z.number().nullable(),
  memLimit: z.number().nullable(),
});
export type ContainerInfo = z.infer<typeof containerInfoSchema>;

export const containerListSchema = z.object({
  available: z.boolean(),
  error: z.string().nullable(),
  items: z.array(containerInfoSchema),
});
export type ContainerList = z.infer<typeof containerListSchema>;

export const containerLogsSchema = z.object({
  id: z.string(),
  name: z.string(),
  lines: z.array(z.object({ stream: z.enum(["stdout", "stderr"]), text: z.string() })),
  truncated: z.boolean(),
});
export type ContainerLogs = z.infer<typeof containerLogsSchema>;

const healthEntry = z.object({
  status: z.enum(["ok", "degraded", "down"]),
  message: z.string().optional(),
});

export const monitorOverviewSchema = z.object({
  checkedAt: z.string(),
  host: z.object({
    available: z.boolean(),
    cpuPercent: z.number().nullable(),
    cpus: z.number().nullable(),
    load: z.tuple([z.number(), z.number(), z.number()]).nullable(),
    memTotal: z.number().nullable(),
    memAvailable: z.number().nullable(),
    uptimeSec: z.number().nullable(),
  }),
  disks: z.array(
    z.object({
      label: z.string(),
      path: z.string(),
      total: z.number(),
      free: z.number(),
    }),
  ),
  docker: z.object({
    available: z.boolean(),
    error: z.string().nullable(),
    version: z.string().nullable(),
    running: z.number().nullable(),
    total: z.number().nullable(),
    /** 볼륨별 사용량 (docker system df). 프록시가 막았으면 null */
    volumes: z.array(z.object({ name: z.string(), size: z.number() })).nullable(),
  }),
  llm: z.object({
    currency: z.string(),
    monthCost: z.number(),
    monthlyBudget: z.number().nullable(),
    ratio: z.number().nullable(),
    blocked: z.boolean(),
    calls30d: z.number(),
    unpricedCalls30d: z.number(),
  }),
  backup: z.object({
    configured: z.boolean(),
    status: z.enum(["none", "ok", "failed", "running"]),
    lastRunAt: z.string().nullable(),
    message: z.string(),
  }),
  /** 버전 저장소 사용량 (11단계, T11.12) */
  versions: z
    .object({
      enabled: z.boolean(),
      paths: z.number(),
      versions: z.number(),
      storedBytes: z.number(),
      logicalBytes: z.number(),
      maxBytes: z.number(),
      lastPrunedAt: z.string().nullable(),
    })
    .nullable(),
  modules: z.record(z.string(), healthEntry),
});
export type MonitorOverview = z.infer<typeof monitorOverviewSchema>;
