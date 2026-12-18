import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import {
  agentApprovalSchema,
  agentRunDetailSchema,
  agentRunSummarySchema,
  agentSkillsResponseSchema,
  agentToolInfoSchema,
  mcpServerSchema,
  memoryListSchema,
  type AgentToolRisk,
} from "./types.ts";
import { z } from "zod";

const BASE = "/api/agent";
const ok = z.object({ ok: z.boolean() });

export const feedbackItemSchema = z.object({
  eventIndex: z.number(),
  rating: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().nullable(),
  updatedAt: z.string(),
});
export type FeedbackItem = z.infer<typeof feedbackItemSchema>;

export const agentStatusSchema = z.object({
  llm: z.boolean(),
  memory: z.object({ configured: z.boolean(), ready: z.boolean() }),
  docs: z.boolean(),
});

const settingsResponse = z
  .object({
    values: z.record(z.string(), z.unknown()),
    secrets: z.record(z.string(), z.boolean()).default({}),
  })
  .loose();

export type McpServerForm =
  | {
      name: string;
      slug: string;
      transport: "http" | "sse";
      url: string;
      headers: Record<string, string>;
    }
  | {
      name: string;
      slug: string;
      /** terminal 컨테이너에서 실행 (7단계, ADR 038) */
      transport: "stdio";
      command: string;
      args: string[];
      env: Record<string, string>;
    };

export const agentApi = {
  status: () => apiRequest(`${BASE}/status`, { schema: agentStatusSchema }),
  runs: () =>
    apiRequest(`${BASE}/runs`, { schema: z.object({ items: z.array(agentRunSummarySchema) }) }),
  run: (id: string) => apiRequest(`${BASE}/runs/${id}`, { schema: agentRunDetailSchema }),
  start: (text: string) =>
    apiRequest(`${BASE}/runs`, {
      method: "POST",
      body: { text },
      schema: z.object({ runId: z.string() }),
    }),
  send: (id: string, text: string) =>
    apiRequest(`${BASE}/runs/${id}/messages`, { method: "POST", body: { text }, schema: ok }),
  stop: (id: string) => apiRequest(`${BASE}/runs/${id}/stop`, { method: "POST", schema: ok }),
  resume: (id: string) => apiRequest(`${BASE}/runs/${id}/resume`, { method: "POST", schema: ok }),
  setAutoApprove: (id: string, enabled: boolean) =>
    apiRequest(`${BASE}/runs/${id}/auto-approve`, {
      method: "POST",
      body: { enabled },
      schema: z.object({ until: z.string().nullable() }),
    }),
  remove: (id: string) => apiRequest(`${BASE}/runs/${id}`, { method: "DELETE", schema: ok }),
  /** 답변 피드백 (T15.18) */
  feedback: (id: string) =>
    apiRequest(`${BASE}/runs/${id}/feedback`, {
      schema: z.object({ items: z.array(feedbackItemSchema) }),
    }),
  setFeedback: (id: string, eventIndex: number, rating: 1 | -1 | 0, comment?: string) =>
    apiRequest(`${BASE}/runs/${id}/feedback`, {
      method: "POST",
      body: { eventIndex, rating, ...(comment === undefined ? {} : { comment }) },
      schema: z.object({ remembered: z.boolean() }),
    }),
  approvals: () =>
    apiRequest(`${BASE}/approvals`, { schema: z.object({ items: z.array(agentApprovalSchema) }) }),
  decide: (id: string, approved: boolean, userInput?: Record<string, string>, remember?: boolean) =>
    apiRequest(`${BASE}/approvals/${id}`, {
      method: "POST",
      body: {
        approved,
        ...(userInput === undefined ? {} : { userInput }),
        ...(remember === true ? { remember: true } : {}),
      },
      schema: ok,
    }),
  tools: () =>
    apiRequest(`${BASE}/tools`, { schema: z.object({ items: z.array(agentToolInfoSchema) }) }),
  skills: () => apiRequest(`${BASE}/skills`, { schema: agentSkillsResponseSchema }),
  skill: (name: string) =>
    apiRequest(`${BASE}/skills/${encodeURIComponent(name)}`, {
      schema: z.object({ name: z.string(), body: z.string(), files: z.array(z.string()) }).loose(),
    }),
  setSkill: (name: string, enabled: boolean) =>
    apiRequest(`${BASE}/skills/${encodeURIComponent(name)}/enabled`, {
      method: "PUT",
      body: { enabled },
      schema: agentSkillsResponseSchema,
    }),
  importSkill: async (file: File) => {
    const res = await fetch(`${BASE}/skills/import`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/zip" },
      body: file,
    });
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const e = z
        .object({ error: z.object({ code: z.string(), message: z.string() }) })
        .safeParse(json);
      throw new ApiRequestError(
        res.status,
        e.success && e.data.error.code === "REAUTH_REQUIRED" ? "REAUTH_REQUIRED" : "BAD_REQUEST",
        e.success ? e.data.error.message : `가져오기 실패 (${res.status})`,
      );
    }
    return z.object({ name: z.string(), files: z.number() }).parse(json);
  },
  mcp: () => apiRequest(`${BASE}/mcp`, { schema: z.object({ items: z.array(mcpServerSchema) }) }),
  mcpCreate: (f: McpServerForm) =>
    apiRequest(`${BASE}/mcp`, {
      method: "POST",
      body: f,
      schema: z.object({ id: z.string() }).loose(),
    }),
  mcpUpdate: (id: string, f: McpServerForm) =>
    apiRequest(`${BASE}/mcp/${id}`, { method: "PUT", body: f, schema: z.object({}).loose() }),
  mcpDelete: (id: string) => apiRequest(`${BASE}/mcp/${id}`, { method: "DELETE", schema: ok }),
  mcpRefresh: (id: string) =>
    apiRequest(`${BASE}/mcp/${id}/refresh`, {
      method: "POST",
      schema: z.object({ server: mcpServerSchema }),
    }),
  mcpApprove: (id: string) =>
    apiRequest(`${BASE}/mcp/${id}/approve`, {
      method: "POST",
      schema: z.object({ server: mcpServerSchema }),
    }),
  mcpEnable: (id: string, enabled: boolean) =>
    apiRequest(`${BASE}/mcp/${id}/enabled`, { method: "PUT", body: { enabled }, schema: ok }),
  mcpTool: (id: string, tool: string, enabled: boolean, risk: AgentToolRisk) =>
    apiRequest(`${BASE}/mcp/${id}/tools/${encodeURIComponent(tool)}`, {
      method: "PUT",
      body: { enabled, risk },
      schema: ok,
    }),
  memory: (q: string, offset: number) =>
    apiRequest(
      `${BASE}/memory?limit=50&offset=${offset}${q === "" ? "" : `&q=${encodeURIComponent(q)}`}`,
      {
        schema: memoryListSchema,
      },
    ),
  forgetItem: (id: string) =>
    apiRequest(`${BASE}/memory/items/${encodeURIComponent(id)}`, { method: "DELETE", schema: ok }),
  forgetRun: (runId: string) =>
    apiRequest(`${BASE}/memory/runs/${runId}`, { method: "DELETE", schema: ok }),
  forgetAll: () => apiRequest(`${BASE}/memory`, { method: "DELETE", schema: ok }),
  settings: async () =>
    (await apiRequest("/api/settings/agent", { schema: settingsResponse })).values,
  /** 값 + 시크릿 저장 여부 (값은 오지 않는다) */
  settingsWithSecrets: () => apiRequest("/api/settings/agent", { schema: settingsResponse }),
  webSearchTest: () =>
    apiRequest(`${BASE}/web-search/test`, {
      method: "POST",
      schema: z.object({ ok: z.boolean(), message: z.string() }),
    }),
  saveSettings: (values: Record<string, unknown>) =>
    apiRequest("/api/settings/agent", {
      method: "PUT",
      body: { values },
      schema: settingsResponse,
    }),
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return "알 수 없는 오류";
}
