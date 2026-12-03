# 022. Outlook 캘린더 (Microsoft Graph): calendarView delta와 회차 단위 저장

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.4, TASK T3.20, 사용자 결정 Q2, ADR 018, 019

## 배경

사용자가 Outlook 캘린더를 쓰기로 해서(Q2) 선택 항목이던 T3.20을 3단계에 넣는다. 계정 연결(OAuth, Graph 토큰)은 ADR 018에서 이미 준비되어 있다.

Graph의 제약:

- 일정 컬렉션(`/me/calendars/{id}/events`)은 delta 조회를 지원하지 않는다. 증분 동기화는 **`calendarView/delta`** 로만 되고,
  이것은 기간(`startDateTime`~`endDateTime`) 안의 일정을 **회차로 펼쳐서**(occurrence/exception/singleInstance) 돌려준다.
- 반복 규칙은 RRULE이 아니라 구조화된 `patternedRecurrence`다. 시간대는 Windows 이름(`Korea Standard Time`)인 경우가 많다.
- 요청 헤더 `Prefer: outlook.timezone="UTC"`로 모든 시각을 UTC로 받을 수 있다.

## 결정

1. **동기화**: `calendarView/delta`로 1년 전~2년 뒤 기간을 받는다. `@odata.nextLink`를 따라가고, `@odata.deltaLink`를 동기화 토큰으로 저장한다.
   30일이 지나면 기간을 새로 잡아 처음부터 받는다. 토큰이 만료(410, `syncStateNotFound`)되면 처음부터 받는다.
   `@removed`와 취소된 회차는 지우고, 시리즈 마스터 항목은 무시한다. Graph가 준 다음 링크라도 Graph 호스트가 아니면 토큰을 보내지 않는다.
2. **회차 단위 저장**: Outlook 반복 일정은 회차마다 내부 일정 하나로 저장하고 `seriesId`(시리즈 마스터 ID)를 둔다 (`rrule`은 null).
   화면에서는 다른 반복 일정처럼 "이 일정만 / 모든 반복"을 고를 수 있다. 리마인더도 저장된 회차로 계산된다.
3. **쓰기**:
   - 이 일정만: 회차(인스턴스) ID에 PATCH(If-Match) 또는 DELETE.
   - 모든 반복: 시리즈 마스터에 PATCH. 제목/장소/설명/알림을 바꾸고, 시각을 옮겼으면 마스터 시작/끝을 같은 만큼 옮긴다.
     반복 규칙은 새로 정했을 때만 바꾼다 (회차에는 규칙이 없으므로 "반복 안 함"으로 보여도 마스터의 규칙을 지우지 않는다). 삭제는 마스터 DELETE.
   - 새 일정: RRULE을 `patternedRecurrence`로 바꿔 POST (매일/매주(요일)/매월(날짜·n번째 요일)/매년, 간격, 횟수/종료일).
     표현할 수 없는 규칙은 오류로 알린다.
   - 시각은 Windows/IANA 이름을 맞추지 않고 UTC로 보낸다. 종일 일정은 자정 경계로 보낸다.
   - 쓰기 뒤에는 회차 목록이 바뀌므로 서비스가 그 캘린더를 다시 동기화한다 (`resyncAfterWrite`).
   - Outlook 반복 일정의 회차는 다른 캘린더로 옮기지 않는다 (옮기기 = 새로 만들기 + 원래 것 지우기라 시리즈 전체가 지워질 수 있다).
4. **표시**: HTML 본문은 표시용 평문으로 바꾼다. 시간대는 `originalStartTimeZone`이 IANA면 그것을, 아니면 소유자 시간대를 쓴다.
   Graph는 알림을 하나만 가지므로 첫 번째 알림만 쓴다.
5. Microsoft 토큰 엔드포인트 주소는 `OAUTH_MICROSOFT_TOKEN_BASE`로 따로 줄 수 있다 (E2E에서 브라우저와 gateway가 다른 주소로 목 서버에 접속한다).
   운영에서는 비워 둔다.

## 결과

- 테스트: `calendar/server/microsoft.test.ts`(페이지/마스터 무시/삭제, 회차·시리즈·단일 쓰기, 시각 이동, 옮기기 금지, RRULE→패턴, HTML/종일),
  E2E `e2e/phase3.spec.ts`(목 Microsoft로 OAuth → Outlook 캘린더 표시 → 회차 수정/새 일정 반영).
- 기간 밖(2년 뒤 이후)의 회차는 보이지 않는다. 기간을 늘리면 첫 동기화가 느려진다.
- 실제 Microsoft 계정 검증은 도메인/HTTPS 준비 후 `docs/accounts.md`대로 한다.
