import { z } from "zod";
import raw from "./prices.snapshot.json" with { type: "json" };

// 알려진 모델 단가 초기값 (T6.8, ADR 034). 출처 models.dev (MIT, packages/llm/THIRD_PARTY.md), 2026-12-03 스냅샷.

const priceRow = z.object({
  providerId: z.string().min(1).max(64),
  modelId: z.string().min(1).max(256),
  input: z.number().min(0),
  output: z.number().min(0),
  cacheRead: z.number().min(0).nullable(),
  cacheWrite: z.number().min(0).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  source: z.string(),
});

export type SnapshotPrice = Omit<z.infer<typeof priceRow>, "source">;

export const PRICE_SNAPSHOT: SnapshotPrice[] = z
  .array(priceRow)
  .parse(raw)
  .map(({ source: _source, ...p }) => p);
