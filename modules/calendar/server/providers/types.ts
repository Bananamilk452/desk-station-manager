import type { CalEvent, EventDraft, Override, StoredCalendar, SyncState } from "../model.ts";

// CalendarProvider (T3.14, SPEC 7.4): 원본 프로토콜을 이 인터페이스 뒤에 숨긴다.

export interface RemoteCalendar {
  remoteId: string;
  name: string;
  color: string | null;
  readOnly: boolean;
  tz: string | null;
  defaultReminders: number[];
}

export interface SyncResult {
  /** true면 upserts가 전체 목록이다 (없는 일정은 지운다) */
  full: boolean;
  upserts: CalEvent[];
  /** 지워진 일정의 uid */
  removed: string[];
  state: SyncState;
}

export interface CalendarProvider {
  /** true면 쓰기 뒤 서비스가 캘린더를 다시 동기화한다 (반환한 일정을 바로 저장하지 않는다) */
  readonly resyncAfterWrite?: boolean;
  discover: () => Promise<RemoteCalendar[]>;
  /** 바뀐 것이 없으면 null */
  sync: (
    cal: StoredCalendar,
    state: SyncState | null,
    known: CalEvent[],
  ) => Promise<SyncResult | null>;
  create: (cal: StoredCalendar, uid: string, draft: EventDraft) => Promise<CalEvent>;
  /** 반복 일정 전체(또는 단일 일정)를 바꾼다. next는 원하는 최종 모델 */
  updateSeries: (cal: StoredCalendar, existing: CalEvent, next: CalEvent) => Promise<CalEvent>;
  /** 한 회차만 바꾸거나 취소한다. next는 override가 반영된 최종 모델 */
  updateOccurrence: (
    cal: StoredCalendar,
    existing: CalEvent,
    next: CalEvent,
    override: Override,
  ) => Promise<CalEvent>;
  remove: (cal: StoredCalendar, existing: CalEvent) => Promise<void>;
}

/** 원본이 먼저 바뀌어 쓰기가 거절됨 (ETag 불일치) */
export class ConflictError extends Error {
  override name = "ConflictError";
}

export class ProviderError extends Error {
  override name = "ProviderError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
