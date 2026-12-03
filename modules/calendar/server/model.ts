import { z } from "zod";
import { PROVIDER_KINDS } from "../shared/types.ts";

// 내부 일정 모델 (SPEC 7.4, ADR 019). 원본 provider의 ID/etag를 함께 저장한다.
// 시각은 "벽시계 문자열 + IANA 시간대"로 둔다. 종일 일정은 날짜만 쓰고 end는 배타적이다.

export const overrideSchema = z.object({
  /** 원래 회차의 시작 (벽시계/날짜, 마스터 시간대 기준) */
  recurrenceId: z.string(),
  cancelled: z.boolean().default(false),
  start: z.string().optional(),
  end: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  /** Google 예외 일정 ID 등 */
  remoteId: z.string().optional(),
});
export type Override = z.infer<typeof overrideSchema>;

export const calEventSchema = z.object({
  uid: z.string(),
  /** DAV 객체 URL, Google 이벤트 ID, ICS UID */
  remoteId: z.string(),
  etag: z.string().nullable(),
  summary: z.string(),
  description: z.string(),
  location: z.string(),
  allDay: z.boolean(),
  start: z.string(),
  end: z.string(),
  tz: z.string(),
  rrule: z.string().nullable(),
  exdates: z.array(z.string()),
  overrides: z.array(overrideSchema),
  reminders: z.array(z.number()),
  status: z.enum(["confirmed", "tentative", "cancelled"]),
  attendees: z.array(z.object({ email: z.string(), name: z.string().nullable() })),
  /** Outlook 반복 일정의 회차면 시리즈 마스터 ID (회차마다 따로 저장한다, ADR 022) */
  seriesId: z.string().nullable().optional(),
  /** DAV 원본 iCalendar (모르는 속성을 보존하려고 둔다) */
  raw: z.string().nullable(),
  updatedAt: z.string(),
});
export type CalEvent = z.infer<typeof calEventSchema>;

export const sourceSchema = z.object({
  id: z.string(),
  kind: z.enum(PROVIDER_KINDS),
  accountId: z.string().nullable(),
  /** ICS 구독 URL 또는 DAV 홈 */
  url: z.string().nullable(),
  name: z.string(),
  color: z.string().nullable(),
});
export type Source = z.infer<typeof sourceSchema>;

export const storedCalendarSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  /** DAV 컬렉션 URL, Google 캘린더 ID, ICS URL */
  remoteId: z.string(),
  name: z.string(),
  color: z.string(),
  visible: z.boolean(),
  readOnly: z.boolean(),
  /** 캘린더 기본 시간대 */
  tz: z.string().nullable(),
  /** Google 캘린더 기본 알림 (분) */
  defaultReminders: z.array(z.number()).default([]),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type StoredCalendar = z.infer<typeof storedCalendarSchema>;

export const syncStateSchema = z.object({
  ctag: z.string().nullable().default(null),
  syncToken: z.string().nullable().default(null),
  etag: z.string().nullable().default(null),
  lastModified: z.string().nullable().default(null),
});
export type SyncState = z.infer<typeof syncStateSchema>;

/** 쓰기 요청 (서버 내부). 화면 입력을 정규화한 형태 */
export interface EventDraft {
  summary: string;
  description: string;
  location: string;
  allDay: boolean;
  start: string;
  end: string;
  tz: string;
  rrule: string | null;
  reminders: number[];
}

export const PALETTE = [
  "#e05a8a",
  "#7c5cd6",
  "#2f8fd8",
  "#1fa37a",
  "#e0a030",
  "#d9534f",
  "#5b6b7f",
  "#c06ad8",
];
