import { z } from "zod";

// agent API 형식 (서버 ↔ agent 앱, ADR 035)

export const AGENT_RUN_STATUSES = [
  "queued",
  "running",
  "waiting_approval",
  "completed",
  "failed",
  "stopped",
] as const;
export const agentRunStatusSchema = z.enum(AGENT_RUN_STATUSES);
export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;

export const toolPreviewSchema = z.object({
  title: z.string(),
  summary: z.string().optional(),
  diff: z.string().optional(),
  fields: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  links: z.array(z.object({ label: z.string(), uri: z.string() })).optional(),
});

/** 화면용 실행 기록 (agent_runs.events) */
export const agentEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("user"),
    at: z.string(),
    text: z.string(),
    skills: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal("assistant"), at: z.string(), text: z.string() }),
  z.object({
    type: z.literal("tool-call"),
    at: z.string(),
    id: z.string(),
    name: z.string(),
    input: z.unknown(),
    risk: z.string(),
    /** 10분 자동 승인으로 승인 카드 없이 실행했다 (ADR 063) */
    autoApproved: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("tool-result"),
    at: z.string(),
    id: z.string(),
    name: z.string(),
    ok: z.boolean(),
    summary: z.string(),
    untrusted: z.boolean().optional(),
    links: z.array(z.object({ label: z.string(), uri: z.string() })).optional(),
  }),
  z.object({
    type: z.literal("approval"),
    at: z.string(),
    approvalId: z.uuid(),
    toolName: z.string(),
  }),
  z.object({
    type: z.literal("decision"),
    at: z.string(),
    approvalId: z.uuid(),
    approved: z.boolean(),
    via: z.string(),
    /** "이 대화에서 자동 승인" (ADR 058) */
    remember: z.boolean().optional(),
  }),
  /** 10분 자동 승인을 켜거나(until) 껐다(null) (ADR 063) */
  z.object({ type: z.literal("auto-approve"), at: z.string(), until: z.string().nullable() }),
  z.object({ type: z.literal("memory"), at: z.string(), count: z.number(), tainted: z.boolean() }),
  /** 대화 앞부분을 요약했다 (ADR 065). count: 요약한 사용자 발화 수 */
  z.object({
    type: z.literal("compacted"),
    at: z.string(),
    count: z.number(),
    summary: z.string(),
  }),
  z.object({ type: z.literal("error"), at: z.string(), message: z.string() }),
  z.object({
    type: z.literal("status"),
    at: z.string(),
    status: agentRunStatusSchema,
    note: z.string().optional(),
  }),
]);
export type AgentEvent = z.infer<typeof agentEventSchema>;

export const agentApprovalSchema = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  toolName: z.string(),
  risk: z.string(),
  status: z.enum(["pending", "approved", "rejected", "expired", "executed", "failed"]),
  requiresReauth: z.boolean(),
  /** "이 대화에서 자동 승인"을 고를 수 있다 (오염된 대화의 read MCP 도구, ADR 058) */
  autoApprovable: z.boolean(),
  preview: toolPreviewSchema,
  input: z.unknown(),
  /** 승인 카드에서 사용자가 입력할 값 (예: PDF 비밀번호) */
  userFields: z.array(
    z.object({ name: z.string(), label: z.string(), secret: z.boolean().optional() }),
  ),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type AgentApproval = z.infer<typeof agentApprovalSchema>;

export const agentRunSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  status: agentRunStatusSchema,
  tainted: z.boolean(),
  steps: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  pendingApprovals: z.number(),
});
export type AgentRunSummary = z.infer<typeof agentRunSummarySchema>;

export const agentRunDetailSchema = agentRunSummarySchema.extend({
  events: z.array(agentEventSchema),
  approvals: z.array(agentApprovalSchema),
  skills: z.array(z.object({ name: z.string(), description: z.string() })),
  cost: z.number().nullable(),
  /** 자동화가 시작한 run (10분 자동 승인을 쓸 수 없다) */
  fromAutomation: z.boolean(),
  /** 10분 자동 승인이 끝나는 시각. 꺼져 있거나 지났으면 null (ADR 063) */
  autoApproveUntil: z.string().nullable(),
});
export type AgentRunDetail = z.infer<typeof agentRunDetailSchema>;

/** SSE (host.events, moduleId "agent") 이벤트 */
export const agentStreamEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("delta"), runId: z.uuid(), text: z.string() }),
  z.object({ kind: z.literal("event"), runId: z.uuid(), event: agentEventSchema }),
  z.object({ kind: z.literal("status"), runId: z.uuid(), status: agentRunStatusSchema }),
]);
export type AgentStreamEvent = z.infer<typeof agentStreamEventSchema>;

export const agentSkillInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  source: z.enum(["user", "module", "bundled"]),
  sourceId: z.string(),
  enabled: z.boolean(),
  license: z.string().nullable(),
  compatibility: z.string().nullable(),
  allowedTools: z.string().nullable(),
  metadata: z.record(z.string(), z.string()).nullable(),
  files: z.array(z.string()),
});

export const agentSkillsResponseSchema = z.object({
  skills: z.array(agentSkillInfoSchema),
  shadowed: z.array(agentSkillInfoSchema),
  problems: z.array(z.object({ dir: z.string(), source: z.string(), reason: z.string() })),
});
export type AgentSkillsResponse = z.infer<typeof agentSkillsResponseSchema>;

export const agentToolInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  risk: z.string(),
  source: z.string(),
  untrusted: z.boolean(),
});
export type AgentToolInfo = z.infer<typeof agentToolInfoSchema>;

// ── MCP (ADR 031) ──

export const mcpToolSnapshotSchema = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.unknown(),
  annotations: z.record(z.string(), z.unknown()).optional(),
});

export const mcpServerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  transport: z.enum(["http", "sse", "stdio"]),
  url: z.string().nullable(),
  /** stdio 서버 (terminal 컨테이너에서 실행, ADR 038) */
  command: z.string().nullable(),
  args: z.array(z.string()),
  enabled: z.boolean(),
  status: z.enum(["unknown", "ok", "changed", "error", "pending"]),
  lastError: z.string().nullable(),
  secretNames: z.array(z.string()),
  tools: z.array(
    mcpToolSnapshotSchema.extend({
      enabled: z.boolean(),
      risk: z.enum(["read", "write", "destructive", "external"]),
    }),
  ),
  /** 아직 승인하지 않은 (새로 받았거나 바뀐) 도구 목록 */
  pending: z.array(mcpToolSnapshotSchema).nullable(),
});
export type McpServerInfo = z.infer<typeof mcpServerSchema>;

// ── 메모리 (ADR 032, 036) ──

export const memoryItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  type: z.string().nullable(),
  date: z.string().nullable(),
  documentId: z.string().nullable(),
  runId: z.string().nullable(),
  source: z.string().nullable(),
  tainted: z.boolean(),
  state: z.string().nullable(),
});
export type MemoryItem = z.infer<typeof memoryItemSchema>;

export const memoryListSchema = z.object({
  enabled: z.boolean(),
  available: z.boolean(),
  items: z.array(memoryItemSchema),
  total: z.number(),
});
