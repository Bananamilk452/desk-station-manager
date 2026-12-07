# 10단계 정리: tasks + AI 액션

완료 기준(TASK 10단계): 할 일의 오늘/예정/전체/칸반 보기, 반복, 마감 알림이 동작한다. 메일에서 할 일을 추출해 적용하고, 같은 입력은 캐시에서 나오며, AI 금지 폴더는 거부된다.

- 할 일 저장소(R21, Q5): [ADR 043](adr/043-tasks-storage-postgres.md) — Postgres 원본, 폰 VTODO 동기화는 하지 않는다
- 모듈 SDK v7(항목 제공자, `ctx.resources`/`ctx.aiPolicy`/`ctx.onNotificationAction`): [ADR 044](adr/044-module-sdk-v7-resources.md)
- AI 액션 실행기, 캐시, AI 금지 폴더: [ADR 045](adr/045-ai-actions-and-ai-forbidden-folders.md)

## 확인 방법

| 기준                                                                                                                          | 자동 검증                                                                                     | 화면 (`docs/screenshots/phase-10/`) |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------- |
| 할 일 CRUD, 오늘(지난 마감 + 오늘)/예정(날짜별)/전체/완료, 프로젝트/태그/우선순위 필터                                        | `modules/tasks/server/tasks.integration.test.ts`, `e2e/phase10.spec.ts` 1                     | `01`                                |
| 하위 작업 깊이 3단계 제한, 순환 금지, 부모를 지우면 함께 지움                                                                 | `tasks.integration.test.ts`, E2E 1                                                            | `01`                                |
| 빠른 추가: 자연어 마감, `#태그`, `+프로젝트`(없으면 만듦), `!우선순위`, 반복("매주 금요일", "평일"), 스포트라이트 `> 할 일 …` | `modules/tasks/shared/quick-add.test.ts`, E2E 1, 4                                            | -                                   |
| 반복: 마감일/완료일 기준, COUNT/UNTIL, 월말, 완료하면 다음 회차를 새 행으로(기록 남음), 시간대/DST                            | `modules/tasks/server/recurrence.test.ts`, `time.test.ts`, `tasks.integration.test.ts`, E2E 2 | -                                   |
| 칸반: 드래그로 상태/순서 변경, 완료 열로 옮기면 완료(반복이면 다음 회차)                                                      | `tasks.integration.test.ts`, E2E 3                                                            | `02`                                |
| 캘린더 마감 레이어: 켜기/끄기, 누르면 할 일 열기, 드래그로 마감 변경                                                          | E2E 5                                                                                         | `03`                                |
| `tasks.due` 알림: 작업 큐(startAfter) + 5분 보조 확인, 같은 회차는 한 번만, "완료"/"내일로 미루기", 마감을 바꾸면 다시 예약   | `tasks.integration.test.ts`, E2E 6                                                            | `04`                                |
| 🔒 링크: 각 모듈 제공자로 확인한 항목만 연결, 사라지면 끊김 표시, 메일/메모 화면에 연결된 할 일                               | `tasks.integration.test.ts`, E2E 7                                                            | `05`                                |
| 메일 "할 일로 만들기"(링크 포함)                                                                                              | E2E 7                                                                                         | `05`                                |
| 에이전트 도구 `list_tasks`/`get_task`/`create_task`/`update_task`/`complete_task`/`delete_task`, 검색 커넥터 `task`           | `tasks.integration.test.ts`(커넥터)                                                           | -                                   |
| 🔒 AI 액션: 서버가 내용을 읽음(메일은 정화 텍스트), `<untrusted_content>`, 도구 없음, SSE, `ai_action:<id>` 사용량            | `apps/gateway/src/routes/ai.integration.test.ts`, `ai/prompts.test.ts`, E2E 7                 | `05`                                |
| 구조화 결과(추출/분류) zod 검증, 틀리면 한 번 더, 목록 밖 라벨 거부                                                           | `ai.integration.test.ts`                                                                      | -                                   |
| 캐시: 같은 입력은 LLM을 부르지 않음(사용량 그대로), 다시 생성, 전체 비우기, 대상 삭제 시 함께 삭제                            | `ai.integration.test.ts`, E2E 7                                                               | -                                   |
| 🔒 적용 전에는 저장/발송 없음(run API는 메모/할 일/메일/파일에 쓰지 않음)                                                     | `ai.integration.test.ts`                                                                      | -                                   |
| 적용: 답장 초안 → 작성 창, 추출 → 고른 항목만 할 일/일정, 교정 diff → etag로 저장(그사이 바뀌면 실패)                         | E2E 7, 8                                                                                      | `05`, `06`                          |
| 🔒 AI 금지 폴더: 상속/정규화/우회 경로, AI 액션 거부, 에이전트 읽기 도구·검색 RAG·메모리 자동 저장, 해제는 재인증             | `apps/gateway/src/ai/policy.test.ts`, `ai.integration.test.ts`, `agent/memory.test.ts`, E2E 9 | `07`                                |

E2E: `docker compose -f compose.yaml -f compose.e2e.yaml up -d` 후 `pnpm test:e2e`(phase10은 메일 계정/LLM provider가 없으면 테스트 메일 서버와 가짜 LLM으로 만든다).
파일 이름순으로는 `phase10`이 `phase2`보다 앞이라, Playwright 프로젝트 `chromium-late`(`phase1x`, `chromium`에 의존)로 나눠 1~9단계가 끝난 뒤에 돈다.

## 구성 요약

- **tasks 모듈** (`modules/tasks`, T10.1~T10.13)
  - 테이블 `tasks`, `task_projects`, `task_links`(`@desk/db/tasks`). 마감은 벽시계(`due_date` + `due_time`) + 시간대, `due_at`/`remind_at`은 계산 값.
  - 서버: `service.ts`(CRUD, 깊이/순환 검사, 순서(실수 position, 간격이 좁으면 다시 번호), 완료/반복, 링크, 마감 알림), `recurrence.ts`(ical.js `Recur`), `routes.ts`, `agent-tools.ts`, `search.ts`.
  - 웹: 할 일 앱(보기/프로젝트/태그, 빠른 추가, 상세 편집, 하위 작업, 링크), 칸반(`@dnd-kit/core`), 다른 앱용 `LinkedTasks`/`CreateTaskDialog`.
  - 자연어 날짜 파서를 `apps/web`에서 `@desk/shared/nl-date`로 옮겨 스포트라이트와 빠른 추가가 같이 쓴다(ADR 028의 파서 그대로).
- **AI 액션** (gateway `src/ai/`, `modules/ai-actions`, T10.14~T10.22)
  - `/api/ai-actions`(목록, `run` SSE, 캐시 비우기), `/api/ai-policies`(목록/추가/해제(재인증)/확인).
  - 메일: 읽기 화면에 "할 일로 만들기", ✨ AI 메뉴(요약/번역/답장 초안/분류/추출), 결과 패널과 적용, 폴더 우클릭 "AI 처리 금지".
  - 메모: ✨ AI 메뉴(요약/번역/분류/추출/교정), diff 적용, 폴더 메뉴 "AI 처리 금지". 파일: 폴더 우클릭 "AI 처리 금지". 설정 > AI: 금지 목록, 캐시 비우기.
- **모듈 SDK v7** (ADR 044): mail/notes/files/calendar/tasks가 항목 제공자를 낸다. 알림 액션 처리기를 모듈이 등록한다.
- 캘린더: 할 일 마감 레이어(점선 테두리, `☐`/`☑`). 검색 소스에 `task`를 더했다.

## 새 의존성

없음. tasks 모듈은 이미 쓰던 `ical.js` 2.2.1, `@dnd-kit/core` 6.3.1(files와 같은 버전)을 쓴다. `chrono-node` 2.10.3은 `apps/web`에서 `packages/shared`로 옮겼다.

## 남은 일 / 다음 단계로 넘긴 것

- 폰 할 일 앱 동기화(VTODO)는 하지 않는다(Q5). 필요해지면 읽기 전용 내보내기를 별도 ADR로.
- 반복 할 일의 다음 회차에 하위 작업은 복사하지 않는다(링크는 복사한다).
- 앱 안 알림 토스트에는 "열기"만 있고 "완료"/"내일로 미루기" 버튼은 Push 알림(Service Worker)과 API에만 있다.
- 대시보드 위젯 "오늘 할 일"(7.21)은 12단계, 모바일 좁은 레이아웃은 13단계.
- 자동화의 AI 금지 적용(T12.11)은 12단계에서 같은 `aiPolicy.check()`를 쓴다.
- 모듈 SDK 버전이 올라 TASK의 12단계 "v7"은 v8, 13단계 "v8"은 v9로 바꿔 적었다.
