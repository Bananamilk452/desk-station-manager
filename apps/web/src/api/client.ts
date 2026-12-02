import type { AppType } from "@desk/gateway/app";
import { hc } from "hono/client";

export function createApiClient(baseUrl: string, fetchImpl?: typeof fetch) {
  return hc<AppType>(baseUrl, fetchImpl === undefined ? {} : { fetch: fetchImpl });
}

export type ApiClient = ReturnType<typeof createApiClient>;

export const api = createApiClient(
  typeof window === "undefined" ? "http://localhost" : window.location.origin,
);

export async function fetchHealth(client: ApiClient = api) {
  const res = await client.api.health.$get();
  return res.json();
}
