import { z } from "zod";

// 캘린더 API 형식 (서버 ↔ 웹). 웹은 원본 프로토콜(CalDAV, Google)을 모른다 (SPEC 7.4).

export const PROVIDER_KINDS = ["local", "google", "caldav", "ics", "microsoft"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const calendarInfoSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  provider: z.enum(PROVIDER_KINDS),
  /** 계정 이름 또는 구독 이름 */
  sourceName: z.string(),
  accountId: z.string().nullable(),
  name: z.string(),
  color: z.string(),
  visible: z.boolean(),
  readOnly: z.boolean(),
  isDefault: z.boolean(),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type CalendarInfo = z.infer<typeof calendarInfoSchema>;

export const occurrenceSchema = z.object({
  /** `<calendarId>|<uid>|<recurrenceId>` */
  id: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  /** 반복 일정의 이 회차 (벽시계/날짜). 단일 일정이면 null */
  recurrenceId: z.string().nullable(),
  recurring: z.boolean(),
  title: z.string(),
  description: z.string(),
  location: z.string(),
  allDay: z.boolean(),
  /** 종일: `YYYY-MM-DD` (end는 다음 날, 배타적). 시간 일정: UTC ISO */
  start: z.string(),
  end: z.string(),
  /** 일정의 시간대 (편집용) */
  tz: z.string(),
  /** 편집용 벽시계 시각 (일정 시간대 기준) */
  wallStart: z.string(),
  wallEnd: z.string(),
  rrule: z.string().nullable(),
  reminders: z.array(z.number()),
  status: z.string(),
  attendees: z.array(z.object({ email: z.string(), name: z.string().nullable() })),
});
export type Occurrence = z.infer<typeof occurrenceSchema>;

export const eventsResponseSchema = z.object({
  items: z.array(occurrenceSchema),
  calendars: z.array(calendarInfoSchema),
});

const wallOrDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/, "YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm 형식");

/** 반복 규칙 (RFC 5545 RRULE 값). 서버가 다시 파싱해 검증한다 */
export const rruleSchema = z
  .string()
  .max(500)
  .regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-:]+)*$/, "지원하지 않는 반복 규칙");

export const eventInputSchema = z.object({
  calendarId: z.string().min(1).max(64),
  title: z.string().trim().max(500),
  description: z.string().max(20_000).default(""),
  location: z.string().max(1000).default(""),
  allDay: z.boolean(),
  start: wallOrDate,
  end: wallOrDate,
  tz: z.string().min(1).max(64),
  rrule: rruleSchema.nullable().default(null),
  reminders: z.array(z.number().int().min(0).max(40_320)).max(5).default([]),
});
export type EventInput = z.infer<typeof eventInputSchema>;

export const eventPatchSchema = eventInputSchema
  .omit({ calendarId: true })
  .partial()
  .extend({
    /** 반복 일정에서 이 회차만 바꿀 때 */
    scope: z.enum(["series", "occurrence"]).default("series"),
    recurrenceId: z.string().max(40).nullable().default(null),
    /** 다른 캘린더로 옮기기 (같은 종류끼리만) */
    calendarId: z.string().min(1).max(64).optional(),
  });
export type EventPatch = z.infer<typeof eventPatchSchema>;

export const icsSubscriptionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: z
    .url({ protocol: /^(https?|webcal)$/ })
    .max(2048)
    .transform((u) => u.replace(/^webcal:/i, "https:")),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});
