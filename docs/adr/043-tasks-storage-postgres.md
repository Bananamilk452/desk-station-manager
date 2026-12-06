# 043. 할 일 저장소: Postgres 원본, 폰 동기화(VTODO)는 하지 않는다

- 상태: 채택
- 날짜: 2026-12-06
- 관련: SPEC 7.16, TASK T10.1~T10.4, 조사 R21, 사용자 확인 Q5, ADR 019(ical.js `Recur`), ADR 020(Radicale)

## 배경

SPEC 7.16은 할 일 원본을 Postgres(`tasks`, `task_projects`, `task_links`)로 두는 안을 기본으로 하고,
폰 할 일 앱(DAVx⁵ + tasks.org 등)과 동기화하려면 Radicale VTODO를 원본으로 하거나 내보내는 안과 비교하라고 한다.
할 일에는 VTODO에 없는 것이 많다: 칸반 순서, 하위 작업 깊이 제한, 메일/노트/일정/파일 링크, "완료일 기준" 반복, 미리 알림 정책.

## 조사 결과

- **Q5 답변 (2026-12-06)**: 폰 할 일 앱과 동기화하지 않는다. Postgres만 쓴다.
- VTODO(RFC 5545)와 맞춰 보면
  - 하위 작업: `RELATED-TO;RELTYPE=PARENT`로 표현은 되지만 클라이언트마다 지원이 다르다(tasks.org는 지원, 다른 앱은 평면 목록).
  - 순서: 표준 속성이 없다. Apple은 `X-APPLE-SORT-ORDER`, tasks.org는 자체 확장을 쓴다. 칸반 열(`doing`)도 `STATUS:IN-PROCESS` 하나뿐이다.
  - "완료일 기준" 반복은 표준이 없다(클라이언트 확장).
  - 링크(메일 ID, 파일 경로)는 `X-` 속성이나 `URL`로만 넣을 수 있고 폰 앱은 쓰지 않는다.
- Radicale를 원본으로 하면 목록/필터/칸반을 열 때마다 CalDAV REPORT를 파싱해야 하고, 순서 변경 한 번이 여러 VTODO PUT이 된다. 충돌(etag) 처리도 생긴다.
- 반복 계산은 캘린더와 같은 `ical.js` `Recur`(ADR 019)로 하면 저장소와 상관없이 RRULE 문자열을 그대로 쓸 수 있다.

## 결정

1. 할 일 원본은 Postgres다. 테이블은 SPEC 이름대로 `tasks`, `task_projects`, `task_links`이고 `@desk/db/tasks`로만 가져다 쓴다(ADR 023 방식).
2. 폰 동기화(VTODO 내보내기/양방향)는 하지 않는다. 나중에 필요하면 Postgres를 원본으로 둔 채 **읽기 전용 VTODO 내보내기**를 별도 ADR로 더한다(RRULE, 마감, 상태, 우선순위는 그대로 옮길 수 있다).
3. 표현
   - 마감: `due_date`(`YYYY-MM-DD`) + `due_time`(`HH:mm`, 없으면 날짜만) + `tz`(IANA). 시각이 있으면 `due_at`(UTC)을 함께 저장해 정렬/알림에 쓴다. 벽시계 기준이라 일광절약시간 전환에도 시각이 유지된다(캘린더와 같다).
   - 상태: `todo` / `doing` / `done` / `cancelled`. 우선순위: 0(없음)~4(긴급).
   - 하위 작업: `parent_id`(부모를 지우면 함께 지움), 깊이 3단계까지.
   - 순서: `position`(실수). 사이에 넣을 때는 앞뒤 값의 중간을 쓰고, 간격이 너무 좁아지면 그 목록을 다시 번호 매긴다.
   - 반복: `rrule`(RRULE 문자열), `repeat_from`(`due` | `completed`), `series_start`(마감 기준 반복의 첫 회차). 완료하면 다음 회차를 **새 행**으로 만들고 완료한 행은 기록으로 남는다(`series_id`로 묶음).
     - 마감 기준: `series_start`부터 RRULE을 돌려 지금 마감보다 뒤의 첫 회차. COUNT/UNTIL이 그대로 지켜진다.
     - 완료일 기준: 완료한 날짜(할 일 시간대)에 원래 시각을 붙인 것을 시작으로 다음 회차. COUNT는 회차를 만들 때마다 1씩 줄여 저장한다.
   - 링크: `task_links(kind, target, title 스냅샷, broken)`. 종류는 `mail` / `note` / `event` / `file`.

## 결과

- 장점: 칸반 순서, 하위 작업, 링크, 반복 정책을 한 트랜잭션으로 다룬다. 목록/필터는 SQL 한 번이다.
- 단점: 폰 할 일 앱에서는 보이지 않는다(웹/PWA로 본다. 13단계 모바일 셸).
- 다시 검토할 조건: 폰 할 일 앱 동기화가 필요해질 때(Q5 답이 바뀔 때).
