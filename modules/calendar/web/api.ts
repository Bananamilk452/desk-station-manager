import { apiRequest } from "@desk/module-sdk/web";
import { settingsResponseSchema } from "@desk/shared";
import { z } from "zod";
import {
  calendarInfoSchema,
  eventsResponseSchema,
  type EventInput,
  type EventPatch,
} from "../shared/types.ts";

const BASE = "/api/modules/calendar";

export const calendarApi = {
  events: (from: string, to: string) =>
    apiRequest(`${BASE}/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
      schema: eventsResponseSchema,
    }),
  sync: () =>
    apiRequest(`${BASE}/sync`, {
      method: "POST",
      schema: z.object({ changed: z.boolean(), items: z.array(calendarInfoSchema) }),
    }),
  create: (input: EventInput) =>
    apiRequest(`${BASE}/events`, {
      method: "POST",
      body: input,
      schema: z.object({ uid: z.string() }),
    }),
  update: (calId: string, uid: string, patch: Partial<EventPatch>) =>
    apiRequest(`${BASE}/events/${calId}/${encodeURIComponent(uid)}`, {
      method: "PATCH",
      body: patch,
      schema: z.object({ uid: z.string() }),
    }),
  remove: (
    calId: string,
    uid: string,
    scope: "series" | "occurrence",
    recurrenceId: string | null,
  ) => {
    const q = new URLSearchParams({ scope });
    if (recurrenceId !== null) q.set("recurrenceId", recurrenceId);
    return apiRequest(`${BASE}/events/${calId}/${encodeURIComponent(uid)}?${q.toString()}`, {
      method: "DELETE",
    });
  },
  patchCalendar: (id: string, body: { color?: string; visible?: boolean }) =>
    apiRequest(`${BASE}/calendars/${id}`, { method: "PATCH", body }),
  subscribe: (body: { name: string; url: string }) =>
    apiRequest(`${BASE}/subscriptions`, {
      method: "POST",
      body,
      schema: z.object({ calendarId: z.string().nullable(), lastError: z.string().nullable() }),
    }),
  unsubscribe: (calId: string) =>
    apiRequest(`${BASE}/subscriptions/${calId}`, { method: "DELETE" }),
  setDefault: async (calendarId: string) => {
    const cur = await apiRequest("/api/settings/calendar", { schema: settingsResponseSchema });
    await apiRequest("/api/settings/calendar", {
      method: "PUT",
      body: { values: { ...cur.values, defaultCalendarId: calendarId } },
    });
  },
  defaultReminder: async (): Promise<number> => {
    const cur = await apiRequest("/api/settings/calendar", { schema: settingsResponseSchema });
    const v = cur.values["defaultReminderMinutes"];
    return typeof v === "number" ? v : 10;
  },
};

/** 브라우저 시간대 */
export function browserTz(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** Date → 주어진 시간대의 벽시계 `YYYY-MM-DDTHH:mm:ss` */
export function wallIn(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${p2(Number(get("hour")) % 24)}:${get("minute")}:${get("second")}`;
}

export function localDate(d: Date): string {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

export function addDaysStr(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}`;
}
