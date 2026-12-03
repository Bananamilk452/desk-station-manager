import { z } from "zod";

// 최근/빈도 가중치 (T5.22). 이 기기(localStorage)에만 둔다. 결과를 고를 때마다 기록하고,
// 점수 = log2(1+횟수) × 최근성 감쇠(반감기 7일).

const KEY = "desk.spotlight.usage";
const MAX_ENTRIES = 200;
const HALF_LIFE_MS = 7 * 24 * 3_600_000;

const entrySchema = z.object({
  key: z.string().max(4096),
  title: z.string().max(500),
  count: z.number().int().min(1),
  last: z.number(),
  /** 다시 열 수 있게 남기는 정보 (앱 딥링크 또는 앱 ID) */
  uri: z.string().max(4096).optional(),
  icon: z.string().max(16).optional(),
});
export type UsageEntry = z.infer<typeof entrySchema>;

export interface UsageStorage {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
}

function storage(): UsageStorage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

export function loadUsage(s: UsageStorage | null = storage()): UsageEntry[] {
  if (s === null) return [];
  try {
    const parsed = z.array(entrySchema).safeParse(JSON.parse(s.getItem(KEY) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function recordUsage(
  entry: Omit<UsageEntry, "count" | "last">,
  now = Date.now(),
  s: UsageStorage | null = storage(),
): void {
  if (s === null) return;
  const list = loadUsage(s);
  const prev = list.find((e) => e.key === entry.key);
  const next: UsageEntry = { ...entry, count: (prev?.count ?? 0) + 1, last: now };
  const rest = list.filter((e) => e.key !== entry.key);
  const out = [next, ...rest].toSorted((a, b) => frecency(b, now) - frecency(a, now));
  s.setItem(KEY, JSON.stringify(out.slice(0, MAX_ENTRIES)));
}

export function frecency(e: Pick<UsageEntry, "count" | "last">, now = Date.now()): number {
  const age = Math.max(0, now - e.last);
  return Math.log2(1 + e.count) * 0.5 ** (age / HALF_LIFE_MS);
}

/** 키별 가산점 (0 ~ 약 0.3) */
export function boostMap(list: UsageEntry[], now = Date.now()): Map<string, number> {
  return new Map(list.map((e) => [e.key, Math.min(0.3, frecency(e, now) * 0.1)]));
}
