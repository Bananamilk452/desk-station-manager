import { z } from "zod";

// 서버 모듈이 ctx.publish로 보낸 SSE 이벤트를 앱에 나눠 준다 (ADR 012).

type Handler = (data: unknown) => void;

const handlers = new Map<string, Set<Handler>>();
const keyOf = (moduleId: string, type: string) => `${moduleId}\u0000${type}`;

export const moduleEventSchema = z.object({
  moduleId: z.string(),
  type: z.string(),
  data: z.unknown(),
});

export function subscribeModuleEvent(moduleId: string, type: string, fn: Handler): () => void {
  const key = keyOf(moduleId, type);
  let set = handlers.get(key);
  if (set === undefined) {
    set = new Set();
    handlers.set(key, set);
  }
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) handlers.delete(key);
  };
}

export function dispatchModuleEvent(raw: unknown): void {
  const parsed = moduleEventSchema.safeParse(raw);
  if (!parsed.success) return;
  const { moduleId, type, data } = parsed.data;
  for (const fn of handlers.get(keyOf(moduleId, type)) ?? []) {
    try {
      fn(data);
    } catch (err) {
      console.error("module event handler failed", err);
    }
  }
}
