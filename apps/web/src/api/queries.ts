import { serializedModuleSchema, type SerializedModule } from "@desk/module-sdk";
import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import { meSchema, systemStatusSchema, type Me } from "@desk/shared";
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

export const statusQuery = queryOptions({
  queryKey: ["system", "status"],
  queryFn: () => apiRequest("/api/system/status", { schema: systemStatusSchema }),
  staleTime: 10_000,
});

/** 로그인돼 있지 않으면 null */
export const meQuery = queryOptions({
  queryKey: ["auth", "me"],
  queryFn: async (): Promise<Me | null> => {
    try {
      return await apiRequest("/api/auth/me", { schema: meSchema });
    } catch (err) {
      if (err instanceof ApiRequestError && (err.status === 401 || err.status === 409)) return null;
      throw err;
    }
  },
  staleTime: 30_000,
});

const moduleListSchema = z.object({ items: z.array(serializedModuleSchema) });

export const modulesQuery = queryOptions({
  queryKey: ["modules"],
  queryFn: async (): Promise<SerializedModule[]> =>
    (await apiRequest("/api/modules", { schema: moduleListSchema })).items,
  staleTime: 60_000,
});
