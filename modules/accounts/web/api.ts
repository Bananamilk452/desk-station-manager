import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import {
  accountInfoSchema,
  accountsOverviewSchema,
  connectionTestResultSchema,
  type AccountServiceName,
  type CredentialAccountInput,
  type OAuthProvider,
} from "@desk/shared";
import { z } from "zod";

const BASE = "/api/accounts";

export const accountsApi = {
  overview: () => apiRequest(BASE, { schema: accountsOverviewSchema }),
  setClient: (
    provider: OAuthProvider,
    body: { clientId: string; clientSecret?: string; tenant?: string },
  ) => apiRequest(`${BASE}/oauth-clients/${provider}`, { method: "PUT", body }),
  deleteClient: (provider: OAuthProvider) =>
    apiRequest(`${BASE}/oauth-clients/${provider}`, { method: "DELETE" }),
  startOAuth: (
    provider: OAuthProvider,
    services: Exclude<AccountServiceName, "send">[],
    accountId: string | null,
  ) =>
    apiRequest(`${BASE}/oauth/start`, {
      method: "POST",
      body: { provider, services, accountId },
      schema: z.object({ url: z.string() }),
    }),
  completeOAuth: (state: string, code: string) =>
    apiRequest(`${BASE}/oauth/complete`, {
      method: "POST",
      body: { state, code },
      schema: z.object({ account: accountInfoSchema, reconnected: z.boolean() }),
    }),
  testInput: (input: CredentialAccountInput) =>
    apiRequest(`${BASE}/test`, { method: "POST", body: input, schema: connectionTestResultSchema }),
  create: (input: CredentialAccountInput) =>
    apiRequest(BASE, {
      method: "POST",
      body: input,
      schema: z.object({ account: accountInfoSchema }),
    }),
  update: (id: string, body: Record<string, unknown>) =>
    apiRequest(`${BASE}/${id}`, {
      method: "PATCH",
      body,
      schema: z.object({ account: accountInfoSchema }),
    }),
  remove: (id: string) => apiRequest(`${BASE}/${id}`, { method: "DELETE" }),
  test: (id: string) =>
    apiRequest(`${BASE}/${id}/test`, { method: "POST", schema: connectionTestResultSchema }),
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export const OAUTH_MESSAGE = "desk-oauth";
