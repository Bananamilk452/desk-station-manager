import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import {
  llmOverviewSchema,
  llmSettingsSchema,
  modelPriceSchema,
  usageSummarySchema,
  type LlmOverview,
  type LlmSettings,
} from "@desk/shared";
import { z } from "zod";

const BASE = "/api/llm";

export type UsageRange = "day" | "week" | "month";

export interface PriceInput {
  providerId: string;
  modelId: string;
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  currency: string;
}

const testResultSchema = z.object({ ok: z.boolean(), message: z.string() });

export const llmApi = {
  overview: () => apiRequest(BASE, { schema: llmOverviewSchema }),
  saveSettings: (body: LlmSettings) =>
    apiRequest(`${BASE}/settings`, { method: "PUT", body, schema: llmSettingsSchema }),
  createProvider: (body: { providerId: string; label: string; values: Record<string, string> }) =>
    apiRequest(`${BASE}/providers`, {
      method: "POST",
      body,
      schema: z.object({ id: z.string() }),
    }),
  updateProvider: (
    id: string,
    body: { label?: string; enabled?: boolean; values?: Record<string, string> },
  ) => apiRequest(`${BASE}/providers/${id}`, { method: "PATCH", body }),
  deleteProvider: (id: string) => apiRequest(`${BASE}/providers/${id}`, { method: "DELETE" }),
  testProvider: (id: string) =>
    apiRequest(`${BASE}/providers/${id}/test`, { method: "POST", schema: testResultSchema }),
  remoteModels: (id: string) =>
    apiRequest(`${BASE}/providers/${id}/remote-models`, {
      schema: z.object({ items: z.array(z.string()) }),
    }),
  addModels: (id: string, models: { modelId: string; label?: string | null }[]) =>
    apiRequest(`${BASE}/providers/${id}/models`, { method: "POST", body: { models } }),
  deleteModel: (id: string) => apiRequest(`${BASE}/models/${id}`, { method: "DELETE" }),
  prices: () =>
    apiRequest(`${BASE}/prices`, { schema: z.object({ items: z.array(modelPriceSchema) }) }),
  savePrice: (body: PriceInput) => apiRequest(`${BASE}/prices`, { method: "PUT", body }),
  deletePrice: (id: string) => apiRequest(`${BASE}/prices/${id}`, { method: "DELETE" }),
  usage: (range: UsageRange) =>
    apiRequest(`${BASE}/usage?range=${range}`, { schema: usageSummarySchema }),
};

export const OVERVIEW_KEY = ["llm", "overview"] as const;
export const PRICES_KEY = ["llm", "prices"] as const;
export const USAGE_KEY = ["llm", "usage"] as const;

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 모델 선택지 등에 쓰는 "provider 이름 / 모델 ID" */
export function modelOptions(
  overview: LlmOverview,
): { id: string; label: string; providerLabel: string; modelId: string }[] {
  return overview.providers.flatMap((p) =>
    p.models.map((m) => ({
      id: m.id,
      label: `${p.label} / ${m.label ?? m.modelId}`,
      providerLabel: p.label,
      modelId: m.modelId,
    })),
  );
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

export function formatCost(value: number, currency = "USD"): string {
  if (currency === "USD") return usd.format(value);
  return `${value.toFixed(4)} ${currency}`;
}

const compact = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 1 });

export function formatCount(value: number): string {
  return compact.format(value);
}

/** 빈 문자열이면 null, 숫자가 아니면 undefined */
export function parseNumber(text: string): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}
