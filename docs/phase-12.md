# 12단계 정리: 자동화 + 대시보드 위젯

완료 기준(TASK 12단계): "매일 아침 8시 브리핑" 규칙이 돌고, "메일이 오면 일정 등록 제안"이 승인 알림으로 오며, 드라이런으로 미리 확인한다. 허용 목록 밖의 쓰기와 `destructive`/`external` 동작은 자동 실행되지 않는다. 대시보드 위젯 배치가 기기별로 저장된다.

- 모듈 SDK v9(`widgets`, `ServerModule.automation`, `ctx.automation.emit`, 도구 `actor`): [ADR 049](adr/049-module-sdk-v9-widgets-automation.md)
- 자동화(규칙/정책/스케줄 R23/웹훅/안전장치/드라이런): [ADR 050](adr/050-automation.md)
- 대시보드 그리드(R24, react-grid-layout 2.4.0): [ADR 051](adr/051-dashboard-grid.md)

## 확인 방법

| 기준                                                                                                                           | 자동 검증                                            | 화면 (`docs/screenshots/phase-12/`) |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------- |
| SDK v9: 위젯 ID/크기 검사와 직렬화, 웹 모듈 위젯 매핑, 자동화 트리거/동작은 `<moduleId>.` 접두사와 같은 모듈 도구만            | `packages/module-sdk/src/index.test.ts`              | -                                   |
| 규칙 저장 검증: 알 수 없는 동작/변수, 앞 단계가 아닌 결과, 형식이 틀린 `{{`                                                    | `routes/automation.integration.test.ts`              | `03`                                |
| 템플릿 변수: 없는 변수는 오류, `??`, 원래 값 넘기기, 프로토타입 경로 차단, 조건 연산자                                         | `automation/templates.test.ts`                       | -                                   |
| 스케줄: 간단 편집기 → cron, 시간대/DST, pg-boss `tz`+`key` 등록/해제                                                           | `automation/schedule.test.ts`, 통합 테스트(브리핑)   | `03`                                |
| "매일 아침 8시 브리핑": read/AI/알림/메모 덧붙이기(허용 목록) 자동 실행, 비용, 버전 출처 `automation`                          | 통합 테스트, `e2e/phase12.spec.ts` 2                 | `03`, `04`                          |
| 🔒 무인 실행 정책: read/알림 즉시, write는 허용 목록만(나머지 제안), destructive/external은 항상 승인 + 재인증                 | `automation/policy.test.ts`, 통합 테스트             | `05`                                |
| 🔒 허용 목록은 write만, 변경은 재인증 + 감사 로그, 규칙 JSON을 DB에 직접 넣어도 우회 못 함                                     | `policy.test.ts`, 통합 테스트, E2E 2                 | -                                   |
| "메일 → 일정 등록 제안": 새 메일 트리거 → AI 추출 → `automation.approval` 알림 → 승인 후 일정 생성. 승인 뒤 내용이 바뀌면 거부 | 통합 테스트, E2E 3                                   | `05`                                |
| 🔒 외부 콘텐츠(메일/웹훅/파일/폰 알림) 실행은 오염 표시, 이후 external은 승인 + 재인증, 승인 대기 만료                         | 통합 테스트                                          | `04`                                |
| 🔒 웹훅: secret(해시)/HMAC(±5분, GitHub 형식), 실패는 같은 404, 64KB 상한, IP/규칙 rate limit, 시크릿으로 다른 API 불가        | `automation/webhook.test.ts`, 통합 테스트, E2E 4     | `06`                                |
| 🔒 안전장치: 자기 트리거 무시, 연쇄 깊이, 동시 실행 1개/시간당 한도, 연속 실패 자동 끄기 + `automation.failed`, 전체 일시정지  | 통합 테스트, E2E 5                                   | `08`                                |
| 규칙 안 에이전트 실행: 도구 범위 밖은 모델에 안 보임, 허용 목록 write만 자동, destructive는 에이전트 승인(재인증)              | 통합 테스트                                          | -                                   |
| 🔒 AI 금지 폴더 항목이 트리거면 LLM 단계 실행 안 함                                                                            | 통합 테스트                                          | -                                   |
| 🔒 드라이런: read와 LLM만 실제 실행(비용, 캐시 안 함), 쓰기/알림은 미리보기, 실행 기록도 안 만듦                               | 통합 테스트, E2E 2                                   | `03`                                |
| 파일 변경 트리거: 글롭 검증(보호 폴더/`..` 거부), 이벤트 종류, 경로별 디바운스                                                 | `modules/files/server/automation.test.ts`            | -                                   |
| 대시보드: 처음 보는 기기는 화면 폭별 기본 배치, 편집(이동/리사이즈/추가/제거/초기화), 기기별 저장, 내용 가리기, 백업 "미구성"  | `apps/web/src/shell/dashboard/layout.test.ts`, E2E 1 | `01`, `02`, `07`                    |

E2E: `docker compose -f compose.yaml -f compose.e2e.yaml up -d` 후 `pnpm test:e2e`(phase12는 `chromium-late`). 새 메일은 가짜 Google의 시험용 경로(`/__test/mail/seed`)로 GreenMail에 넣고 동기화한다. 받은편지함이 비어 있던 첫 동기화는 트리거하지 않으므로 먼저 한 통을 받아 둔다.

## 구성 요약

- **자동화 코어** (gateway `src/automation/`)
  - `templates.ts`(변수/조건), `policy.ts`(`decideMode`, 허용 목록 검사), `schedule.ts`(cron/시간대, cron-parser), `webhook.ts`(시크릿/HMAC), `context.ts`(AsyncLocalStorage 출처, 최근 쓴 경로), `core-defs.ts`(코어 트리거/동작), `service.ts`(저장/실행/승인/드라이런/안전장치), `hooks.ts`(공개 웹훅).
  - 테이블 `automation_rules`, `automation_runs`, `agent_runs.origin/tool_scope/auto_allow`(0009).
  - API `/api/automation`(카탈로그, 규칙 CRUD/켜기/지금 실행/웹훅 시크릿, 드라이런, 실행 목록/상세/승인/중지), 공개 `POST /api/hooks/:ruleId`.
  - 작업: `automation.run`, `automation.tick`(규칙별 pg-boss 일정), `automation.expire`(10분마다).
  - 모듈 `automation`: 설정(전체 일시정지, 승인 기한, 연속 실패 한도, 연쇄 깊이), 알림 `automation.approval`/`automation.failed`/`automation.notice`, 앱, 위젯.
- **트리거**: 스케줄, 웹훅, 직접 실행(코어), 새 메일(mail), 파일 변경(files), 일정 시작 전(calendar), 할 일 마감(tasks), 폰 배터리 부족/폰 알림(kdeconnect, 코어).
- **동작**: 알림, AI 액션, 에이전트 실행(코어), 메일 찾기/읽기/초안, 메모 읽기/만들기/덧붙이기(새 `append_note`), 할 일 목록/만들기/완료, 일정 목록/만들기.
- **웹**: 자동화 앱(규칙 목록, 템플릿 3개, 트리거/조건/동작/허용 목록/제한 편집기, 스키마 폼, 드라이런 결과, 실행 기록과 승인/거부, 웹훅 시크릿 1회 표시, 전체 일시정지), 바탕화면 대시보드(편집 도구 막대, 위젯 9종).

## 새 의존성

- `cron-parser` 5.10.7 (gateway, MIT): pg-boss 12가 이미 쓰는 같은 버전. 저장 전 cron/시간대 검증과 다음 실행 시각 계산 (ADR 050).
- `react-grid-layout` 2.4.0 (web, MIT, 2026-12-01 릴리스): 대시보드 그리드. 터치 지원, React 컴포넌트 (ADR 051).

## 남은 일 / 다음 단계로 넘긴 것

- 자동화가 만든 할 일/일정이 나중에 일으키는 마감/시작 트리거는 출처를 알 수 없어 깊이만 센다(시간당 한도로 막는다).
- 새 메일 "본문" 조건은 미리보기(앞부분)에서 찾는다.
- 웹훅은 메인 허용 대역을 따른다. 인터넷에서 받으려면 허용 대역을 넓히거나 리버스 프록시에서 이 경로만 연다(14단계 설치 문서).
- 드라이런의 에이전트 단계는 실행하지 않고 도구 범위와 정책만 보여 준다.
- 모바일 셸의 "홈" 탭(13단계)은 같은 대시보드 배치를 쓴다. 터치 편집이 스크롤과 충돌하면 13단계에서 목록 편집으로 바꾼다.
- 백업 위젯은 14단계 전까지 "미구성"이다.
