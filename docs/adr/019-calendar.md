# 019. 캘린더: 내부 모델, ical.js 반복 계산, provider, 동기화/리마인더, FullCalendar

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.4, TASK T3.14~T3.24, ADR 017, 020

## 조사 결과 (2026-12-03, npm 레지스트리)

| 패키지                | 버전  | 최근 릴리스 | 판단                                                                                                               |
| --------------------- | ----- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `ical.js`             | 2.2.1 | 2025-08     | 채택. iCalendar/vCard 파서, RRULE 반복기, VTIMEZONE. Mozilla(Thunderbird) 유지, 타입 포함                          |
| `rrule`               | 2.8.1 | 2023-11     | **미채택**. 3년간 릴리스가 없다. ical.js의 `Recur` 반복기로 충분하다                                               |
| `tsdav`               | 2.5.2 | 2026-11     | 채택 (`@desk/dav`에서). PROPFIND/multiget XML 처리. 쓰기는 상태 코드/ETag를 직접 다루려고 fetch로 한다             |
| `@fullcalendar/react` | 7.1.5 | 2026-11     | 채택. 월/주/일/목록 보기, 드래그/리사이즈/범위 선택, 한국어 로캘. v7부터 플러그인이 `@fullcalendar/react/*` 진입점 |
| `temporal-polyfill`   | 1.0.9 | 2026        | FullCalendar v7의 peer 의존성                                                                                      |
| `@schedule-x/react`   | 4.1.0 | 2026-01     | 미채택. 드래그/리사이즈가 별도 플러그인이고 FullCalendar보다 생태계/문서가 작다                                    |

## 결정

1. **내부 일정 모델** (`modules/calendar/server/model.ts`): 시각은 **벽시계 문자열 + IANA 시간대**(`2026-12-03T10:00:00` + `Asia/Seoul`),
   종일 일정은 날짜(`end`는 배타적). 반복은 RRULE 문자열, `exdates`, `overrides`(RECURRENCE-ID 예외, 취소 포함). 원본 provider의
   ID(`remoteId`)/ETag와 DAV 원본 iCalendar(`raw`)를 함께 둔다. UI는 원본 프로토콜을 모른다.
2. **반복 펼치기**: ical.js `Recur`를 시간대 없는(floating) 시각으로 돌려 벽시계 회차를 얻고, 회차마다 Intl로 UTC를 구한다.
   그래서 일광절약시간 전환에도 현지 시각이 유지된다. 없는 시각(봄)은 뒤로 밀고, 두 번 있는 시각(가을)은 이른 쪽.
   IANA가 아닌 TZID(Outlook의 Windows 이름 등)는 같은 파일의 VTIMEZONE으로 UTC를 구한 뒤 소유자 시간대로 옮긴다.
   반복 횟수 2만, 회차 2천 개로 제한한다.
3. **원본을 고칠 때 보존**: DAV 일정을 고치면 원본 VEVENT의 모르는 속성(ATTENDEE, ORGANIZER, X-*, CATEGORIES)을 그대로 두고 관리 속성만
   바꾸며 SEQUENCE를 올린다. 취소한 회차는 EXDATE로 쓴다.
4. **Provider** (`CalendarProvider`: discover/sync/create/updateSeries/updateOccurrence/remove):
   - 로컬(Radicale)과 일반 CalDAV: 같은 구현(`DavCalendarProvider`). 동기화는 ETag 목록 비교 + multiget, 쓰기는 If-Match/If-None-Match.
     412면 "다른 기기에서 먼저 바뀜"(409)으로 알리고 다음 동기화로 최신을 받는다.
   - Google: `calendarList`, `events?syncToken=`(증분, 410이면 처음부터), 초기 범위 1년 전부터. 반복 예외(`recurringEventId`)는
     마스터의 `overrides`로 합친다. 한 회차 수정/삭제는 인스턴스 ID(`<id>_<UTC 시각>`)에 PATCH/DELETE. If-Match로 충돌 감지.
   - ICS 구독: URL 폴링(ETag/Last-Modified), 읽기 전용, 10MB 제한, 기본 60분 주기.
   - Microsoft Graph(T3.20, 선택): **이번 단계에서 구현하지 않는다.** 계정 연결(OAuth)과 토큰은 준비되어 있고, Graph의 반복 패턴을
     RRULE로 바꾸는 작업이 필요하다. 연결된 Microsoft 계정의 캘린더는 아직 목록에 나오지 않는다.
5. **저장**: 모듈 kv (`calendars`, `subscriptions`, `events:<id>`, `sync:<id>`, `reminders.last`)에 캐시하고 메모리 캐시를 둔다.
   원본이 진짜이며 kv는 지워도 다시 받는다. 캘린더 ID는 `sha256(sourceId|remoteId)` 앞 16자리라 다시 발견해도 같다.
   소스는 로컬 Radicale + 캘린더 기능이 있는 계정(Google, CalDAV) + ICS 구독에서 매번 계산한다.
6. **동기화 스케줄** (T3.21): pg-boss cron `calendar.sync` 5분마다, 앱을 열 때 한 번, "지금 동기화" 버튼. 캘린더별 직렬 실행(락).
7. **리마인더** (T3.24): pg-boss cron `calendar.reminders` 1분마다. 지난 확인 시각부터 지금 사이에 알림 시각이 든 회차만
   `calendar.reminder`(토스트 + Push)로 보낸다. 서버가 오래 꺼져 있었으면 최근 15분까지만 보낸다. 회차마다 job을 예약하는 방식보다
   일정 변경/삭제에 따른 예약 취소가 필요 없어 단순하다. 링크는 `/app/calendar?date=…&event=…`.
8. **UI** (T3.22, T3.23): FullCalendar v7 Pulse 테마의 CSS 변수를 셸의 shadcn 토큰에 연결해 사쿠라 테마/다크 모드를 따른다.
   캘린더별 표시/색상, 새 일정 기본 캘린더(설정 `calendar.defaultCalendarId`), ICS 구독 추가/삭제. 반복 일정을 끌어 옮기면
   "이 일정만 / 모든 반복"을 묻는다. 시간대가 브라우저와 다른 일정은 일정 시간대로 편집한다.

## 결과

- 테스트: `ical.test.ts`(시간대, DST, RRULE/EXDATE/RECURRENCE-ID, VALARM, 비IANA TZID, 원본 보존), `service.test.ts`(Google 증분/쓰기/
  인스턴스, 410, 읽기 전용, ICS ETag, 리마인더 1회, Radicale 왕복/충돌), E2E `e2e/phase3.spec.ts`(목 Google로 양방향).
- 캘린더가 아주 크면(수만 개) kv 한 값이 커진다. 그때는 전용 테이블로 옮긴다 (새 ADR).
