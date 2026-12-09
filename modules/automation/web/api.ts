import { apiRequest } from "@desk/module-sdk/web";
import {
  catalogSchema,
  destinationSchema,
  dryRunResultSchema,
  ruleSchema,
  runDetailSchema,
  runSummarySchema,
  settingsResponseSchema,
  type DestinationInput,
  type RuleInput,
} from "@desk/shared";
import { z } from "zod";

// 자동화 API (gateway `/api/automation`, ADR 050)

const base = "/api/automation";

export const automationApi = {
  catalog: () => apiRequest(`${base}/catalog`, { schema: catalogSchema }),
  rules: () => apiRequest(`${base}/rules`, { schema: z.object({ items: z.array(ruleSchema) }) }),
  create: (rule: RuleInput) =>
    apiRequest(`${base}/rules`, { method: "POST", body: rule, schema: ruleSchema }),
  update: (id: string, rule: RuleInput) =>
    apiRequest(`${base}/rules/${id}`, { method: "PUT", body: rule, schema: ruleSchema }),
  setEnabled: (id: string, enabled: boolean) =>
    apiRequest(`${base}/rules/${id}/enabled`, {
      method: "PATCH",
      body: { enabled },
      schema: ruleSchema,
    }),
  remove: (id: string) => apiRequest(`${base}/rules/${id}`, { method: "DELETE" }),
  runNow: (id: string) =>
    apiRequest(`${base}/rules/${id}/run`, {
      method: "POST",
      schema: z.object({ runId: z.string().nullable(), skipped: z.string().optional() }),
    }),
  webhookSecret: (id: string) =>
    apiRequest(`${base}/rules/${id}/webhook-secret`, {
      method: "POST",
      schema: z.object({ secret: z.string(), url: z.string() }),
    }),
  dryRun: (rule: RuleInput, event?: Record<string, unknown>) =>
    apiRequest(`${base}/dry-run`, {
      method: "POST",
      body: event === undefined ? { rule } : { rule, event },
      schema: dryRunResultSchema,
    }),
  runs: (q: { ruleId?: string; limit?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.ruleId !== undefined) p.set("ruleId", q.ruleId);
    p.set("limit", String(q.limit ?? 50));
    return apiRequest(`${base}/runs?${p.toString()}`, {
      schema: z.object({ items: z.array(runSummarySchema) }),
    });
  },
  run: (id: string) => apiRequest(`${base}/runs/${id}`, { schema: runDetailSchema }),
  decide: (id: string, approved: boolean) =>
    apiRequest(`${base}/runs/${id}/decide`, { method: "POST", body: { approved } }),
  stop: (id: string) => apiRequest(`${base}/runs/${id}/stop`, { method: "POST" }),
  destinations: () =>
    apiRequest(`${base}/destinations`, {
      schema: z.object({ items: z.array(destinationSchema) }),
    }),
  createDestination: (input: DestinationInput) =>
    apiRequest(`${base}/destinations`, { method: "POST", body: input, schema: destinationSchema }),
  updateDestination: (id: string, input: DestinationInput) =>
    apiRequest(`${base}/destinations/${id}`, {
      method: "PUT",
      body: input,
      schema: destinationSchema,
    }),
  removeDestination: (id: string) => apiRequest(`${base}/destinations/${id}`, { method: "DELETE" }),
  testDestination: (id: string) =>
    apiRequest(`${base}/destinations/${id}/test`, {
      method: "POST",
      schema: z.object({ status: z.number() }),
    }),
  settings: () => apiRequest("/api/settings/automation", { schema: settingsResponseSchema }),
  saveSettings: (values: Record<string, unknown>) =>
    apiRequest("/api/settings/automation", { method: "PUT", body: { values } }),
};
