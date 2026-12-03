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

/**
 * OAuth 팝업(/oauth/callback)의 결과를 받는다. 셸은 COOP same-origin이라 팝업이 Google로 갔다 오면 opener가 끊긴다.
 * 그래서 같은 출처 BroadcastChannel을 주로 쓰고, opener postMessage도 함께 받는다.
 */
export function listenOAuth(fn: (r: { ok: boolean; message: string }) => void): () => void {
  const handle = (d: unknown) => {
    if (typeof d !== "object" || d === null || !("type" in d) || d.type !== OAUTH_MESSAGE) return;
    fn({
      ok: "ok" in d && d.ok === true,
      message: "message" in d && typeof d.message === "string" ? d.message : "",
    });
  };
  const onMessage = (e: MessageEvent<unknown>) => {
    if (e.origin === location.origin) handle(e.data);
  };
  window.addEventListener("message", onMessage);
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(OAUTH_MESSAGE);
  channel?.addEventListener("message", (e: MessageEvent<unknown>) => handle(e.data));
  return () => {
    window.removeEventListener("message", onMessage);
    channel?.close();
  };
}
