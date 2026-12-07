# 049. 모듈 SDK v9: 대시보드 위젯(`widgets`), 자동화 트리거/동작(`automation`)

- 상태: 채택
- 날짜: 2026-12-07
- 관련: SPEC 5.2, 7.20, 7.21, TASK T12.1, T12.2, ADR 006(매니페스트 안정 계약), ADR 044, ADR 047, ADR 050, ADR 051

## 배경

12단계에서 모듈이 선언해야 하는 것이 두 가지 늘었다.

1. **위젯** (SPEC 7.21): ID, 이름, lazy 컴포넌트, 크기(기본/최소/최대 그리드 칸), 새로고침 주기. 셸이 `GET /api/modules`로 목록을 받고 컴포넌트는 웹 모듈에서 lazy로 불러야 한다.
2. **자동화 트리거/동작** (SPEC 7.20): 트리거는 모듈 안에서 일어나는 일(새 메일, 파일 변경, 할 일 마감, 일정 시작 전)이고, 동작은 "대응하는 에이전트 도구의 등급을 그대로 쓴다".

SPEC 5.2 초안은 둘 다 `ModuleManifest`에 두었지만, 매니페스트는 서버와 웹이 함께 import하는 직렬화 가능한 부분이다(ADR 006). 트리거의 거르기 함수, 최근 이벤트 읽기는 서버 코드이고 위젯 컴포넌트는 웹 코드다. `agentTools`, `resources`도 같은 이유로 `ServerModule`에 있다.

## 결정

`MODULE_SDK_API_VERSION`을 9로 올린다.

### 위젯

- 매니페스트 `widgets?: WidgetDef[]` (직렬화 가능, `GET /api/modules`에 포함)
  - `{ id: "<moduleId>.<name>", name, description?, size: { w, h, minW?, minH?, maxW?, maxH? }, refreshSec?, link? }`
  - 크기는 12열 그리드의 칸 수(1~12), 기본 크기는 최소/최대 안. `refreshSec` 5~86400(기본 60). `link`는 `/app/`로 시작하는 딥링크.
- 웹 모듈 `widgets?: Record<widgetId, () => Promise<{ default: ComponentType<WidgetProps> }>>`
  - 매니페스트에 없는 ID는 `defineWebModule`이 거부한다.
  - `WidgetProps = { widgetId, hidden, visible, refreshMs, openLink }`. `hidden`은 "내용 가리기", `visible`이 false면 폴링을 멈춘다.

### 자동화

- `ServerModule.automation?: (ctx) => { triggers?: AutomationTriggerDef[]; actions?: AutomationActionDef[] }`
- `AutomationTriggerDef`: `{ id: "<moduleId>.<name>", name, description?, config: zod 객체, variables: [{ path, label }], untrusted, matches?(config, event), debounce?(config, event), samples?(config, { limit }) }`
  - `config`는 규칙마다 고르는 조건(계정, 폴더, 경로 글롭 등). 저장할 때 이 스키마로 검증해 기본값을 채워 저장한다.
  - `variables`는 템플릿에서 쓸 수 있는 `trigger.<path>` 목록. 저장할 때 이 목록(또는 그 아래 경로)만 허용한다.
  - `untrusted`: 메일/웹훅/파일/폰 알림처럼 외부에서 온 내용. 실행이 "외부 콘텐츠를 읽음"으로 시작한다.
  - `samples`: 드라이런의 "최근 실제 이벤트".
  - 설정 타입이 다른 정의를 한 목록에 담으려고 메서드 문법으로 둔다. `defineTrigger()`로 타입을 추론한다.
- `AutomationActionDef`: `{ id: "<moduleId>.<name>", name, description?, tool }` — **같은 모듈의 에이전트 도구를 가리킨다.** 입력 스키마, 위험도(`risk`, `riskFor`), 미리보기, 실행을 그 도구에서 가져온다. 다른 모듈의 도구는 시작할 때 거부한다.
- `ctx.automation.emit(triggerId, event)`: 자기 트리거(`<moduleId>.*`)만 알린다. `event = { data, resource?, summary? }`. 맞는 규칙 찾기와 실행은 gateway가 비동기로 하므로 바로 돌아온다.
- `AgentToolContext.actor?: "agent" | "automation"`, `dryRun?: boolean`: 자동화 동작이나 자동화가 시작한 에이전트 run에서 부르면 `automation`. 메모/파일 도구는 이 값으로 버전 출처를 `automation`으로 남긴다(ADR 047이 예고한 확장). 드라이런은 read 도구만 `dryRun: true`로 부른다.

### 이번 단계의 선언

| 모듈                                        | 트리거                                                                                                                | 동작 (도구)                                                    | 위젯                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| mail                                        | `mail.new`                                                                                                            | `mail.read`(read_mail), `mail.get`(get_mail), `mail.draft`     | `mail.unread`                                                                                 |
| files                                       | `files.changed`                                                                                                       | -                                                              | -                                                                                             |
| notes                                       | -                                                                                                                     | `notes.read`, `notes.create`, `notes.append`(새 `append_note`) | -                                                                                             |
| tasks                                       | `tasks.due`                                                                                                           | `tasks.list`, `tasks.create`, `tasks.complete`                 | `tasks.today`                                                                                 |
| calendar                                    | `calendar.before_start`                                                                                               | `calendar.list_events`, `calendar.create_event`                | `calendar.today`                                                                              |
| (코어)                                      | `automation.schedule`, `automation.webhook`, `automation.manual`, `kdeconnect.battery_low`, `kdeconnect.notification` | `automation.notify`, `automation.ai`, `automation.agent`       | -                                                                                             |
| automation                                  | -                                                                                                                     | -                                                              | `automation.recent`                                                                           |
| agent / llm-settings / kdeconnect / monitor | -                                                                                                                     | -                                                              | `agent.status`, `llm-settings.cost`, `kdeconnect.battery`, `monitor.system`, `monitor.backup` |

kdeconnect는 gateway 코어 서비스(ADR 040)라 트리거도 코어가 선언한다.

## 결과

- 장점: 동작의 위험도/미리보기/입력 검증이 에이전트 도구와 한 곳에서 관리된다. 자동화가 도구 등급을 낮추거나 우회할 방법이 없다.
- 단점: 도구가 없는 동작(알림, AI 액션, 에이전트 실행)은 코어 동작으로 따로 둔다.
- 테스트용 `createFakeCtx`에 `automation`(기록만)을 더했다.
- 다음 단계(13단계)의 SDK는 v10이다(`app.mobile`, `shareTargets`).
