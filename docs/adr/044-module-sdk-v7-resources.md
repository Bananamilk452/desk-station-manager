# 044. 모듈 SDK v7: 항목 제공자(`resources`), `ctx.resources`/`ctx.aiPolicy`/`ctx.onNotificationAction`

- 상태: 채택
- 날짜: 2026-12-06
- 관련: SPEC 5.2, 7.16, 7.17, TASK T10.5, T10.10, T10.15, T10.18, ADR 006(매니페스트 안정 계약), ADR 035

## 배경

10단계에서 모듈 사이에 세 가지가 필요해졌다.

1. **링크 검증** (T10.5): 할 일이 메일/메모/일정/파일을 가리킬 때 "각 모듈의 검증 함수로 확인"하고, 대상이 사라지면 끊김으로 표시한다.
2. **AI 액션 입력** (T10.15): 서버가 대상 내용을 직접 읽는다(클라이언트가 보낸 본문을 믿지 않는다). 메일은 정화된 텍스트여야 한다.
3. **AI 금지 폴더** (T10.18): 판단은 `aiPolicy.check()` 한 함수로 모으고, 모듈의 에이전트 읽기 도구도 같은 함수를 쓴다.

또 할 일 마감 알림의 "완료"/"내일로 미루기" 버튼(T10.10)을 모듈이 처리해야 하는데, 알림 액션 처리기는 gateway 내부(에이전트 승인)만 등록할 수 있었다.

## 조사 결과

- 모듈끼리 서버 코드를 직접 import하는 예는 있지만(notes → files의 경로 검증), 메일 본문 읽기처럼 서비스 인스턴스(IMAP 풀, DB 핸들)가 필요한 것은 import로 풀 수 없다. 모듈의 서비스는 `ModuleContext`마다 만들어진다.
- 항목 식별자는 이미 검색 커넥터의 externalId로 정해져 있다: 메일은 메시지 ID, 파일/메모는 파일 볼륨 가상 경로, 일정은 `<calendarId>|<uid>`.
- AI 금지 판단에는 항목의 "범위"가 필요하다: 메일은 계정 + 메일함 경로(+구분자), 파일/메모는 가상 경로. 심볼릭 링크로 금지 폴더에 돌아 들어가는 경우를 막으려면 링크를 푼 실제 위치로도 봐야 한다.

## 결정

`MODULE_SDK_API_VERSION`을 7로 올린다. 매니페스트(`ModuleManifest`) 필드는 바꾸지 않는다.

1. `ServerModule.resources?: (ctx) => ResourceProviderDef[]`
   - `{ kind, describe(id) → ResourceInfo | null, read?(id) → ResourceContent | null }`. 종류(`mail`/`note`/`event`/`file`/`task`)마다 제공자는 하나다(중복이면 시작 거부).
   - `ResourceInfo = { ref, title, uri, scope? }`. `scope`는 AI 금지 판단 범위(`{ type: "mail", accountId, folderPath, delimiter }` | `{ type: "path", path }`)이고 일정/할 일은 없다.
   - 제공자는 식별자를 그대로 믿지 않고 검증한다(메일 uuid 형식, 파일은 `resolveSafePath`). 메일 `read`는 정화한 텍스트(텍스트 부분 또는 HTML을 글자만 남긴 것)와 보낸 사람/받는 사람/날짜를 준다. 메모 `read`는 etag도 준다.
   - 이번 단계의 제공자: mail(describe/read), notes(describe/read), files(describe), calendar(describe), tasks(describe).
2. `ctx.resources`: `describe(ref)`, `read(ref)`, `removed(items)`
   - gateway가 종류별 제공자로 보낸다. `describe` 오류는 "없음"으로 본다. 제공자가 다른 항목을 돌려주면 버린다.
   - `removed`: 항목이 지워졌다고 알린다(파일/메모 폴더는 접두사). 지금은 AI 액션 캐시를 지운다(T10.17). 메일 동기화/삭제, 파일 감시자가 부른다.
3. `ctx.aiPolicy.check(ref | scope) → { allowed, reason? }` (ADR 045)
   - 모듈의 에이전트 읽기 도구는 금지면 결과 대신 `aiBlockedResult(label)`(`{ aiBlocked: true, item, message }`)을 돌려준다. gateway는 이 표시를 보고 메모리 자동 저장에서 그 도구 호출의 입력과 결과를 뺀다.
   - 파일/메모 도구는 `@desk/module-files/ai-policy`의 `checkAiPath`로 입력 경로와 링크를 푼 실제 경로를 모두 본다.
4. `ctx.onNotificationAction(category, handler)`: 자기 카테고리(`<moduleId>.*`)의 알림 버튼 처리기. 처리기는 `{ notificationId, actionId, tag, link }`를 받는다.
   gateway의 `registerActionHandler`도 같은 정보(tag, link)를 넘기도록 바꿨다(에이전트 승인 처리기는 무시한다).

## 결과

- 장점: 할 일 링크, AI 액션, AI 금지 판단이 모듈 내부 구현을 몰라도 같은 식별자로 동작한다. 새 종류는 제공자 하나로 붙는다.
- 단점: 모듈 SDK 버전이 하나 올라 TASK의 12단계 "모듈 SDK v7"(위젯/자동화)은 v8, 13단계 "v8"(모바일/공유 타깃)은 v9가 된다.
- 테스트용 `createFakeCtx`(`@desk/module-files/test-ctx`)에 `resources`(기본: 없음), `aiPolicy`(기본: 허용), `onNotificationAction`(등록 기록)을 더했다.
- 다시 검토할 조건: 연락처/폰 문자 등 다른 종류를 링크하거나 AI 액션 대상으로 넣을 때(제공자를 더한다).
