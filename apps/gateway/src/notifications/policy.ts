import { createHash } from "node:crypto";
import type { NotificationChannel } from "@desk/module-sdk";

// 채널 정책 (T1.57, SPEC 7.11): 활성 탭이 있으면 토스트만, 없으면 Push. "항상 둘 다" 옵션.

export interface DeliveryPlan {
  toast: boolean;
  push: boolean;
}

export function planDelivery(
  channel: NotificationChannel,
  alwaysBoth: boolean,
  hasActiveClient: boolean,
): DeliveryPlan {
  if (alwaysBoth || channel === "both") return { toast: true, push: true };
  if (channel === "toast") return { toast: true, push: false };
  if (channel === "push") return { toast: false, push: true };
  return hasActiveClient ? { toast: true, push: false } : { toast: false, push: true };
}

export function toChannel(
  value: string | undefined,
  fallback: NotificationChannel,
): NotificationChannel {
  return value === "auto" || value === "toast" || value === "push" || value === "both"
    ? value
    : fallback;
}

/** 카테고리별 분당 발송 제한 (T1.58). 고정 창 카운터. */
export class CategoryRateLimiter {
  readonly #windows = new Map<string, { start: number; count: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  allow(category: string, perMinute: number): boolean {
    const t = this.#now();
    const w = this.#windows.get(category);
    if (w === undefined || t - w.start >= 60_000) {
      this.#windows.set(category, { start: t, count: 1 });
      return true;
    }
    if (w.count >= perMinute) return false;
    w.count++;
    return true;
  }
}

/** Push 엔드포인트 검증: HTTPS이고 IP 리터럴/localhost가 아니어야 한다 (내부망 요청 위조 방지). */
export function isValidPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  const host = url.hostname;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local")
  )
    return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[")) return false;
  return host.includes(".");
}

/** Push Topic 헤더 (base64url 32자 이내). 같은 tag면 push 서비스가 이전 메시지를 대체한다. */
export function pushTopic(tag: string | null): string | undefined {
  if (tag === null || tag === "") return undefined;
  return createHash("sha256").update(tag).digest("base64url").slice(0, 32);
}
