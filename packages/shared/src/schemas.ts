import { z } from "zod";

export const idSchema = z.string().min(1).max(128);

export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const paginationQuerySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export const healthStatusSchema = z.object({
  status: z.enum(["ok", "degraded", "down"]),
  version: z.string(),
  uptimeSec: z.number().nonnegative(),
  checks: z.record(z.string(), z.enum(["ok", "down"])),
});

export type HealthResponse = z.infer<typeof healthStatusSchema>;
