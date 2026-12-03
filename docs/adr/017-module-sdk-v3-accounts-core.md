# 017. 모듈 SDK v3와 연결된 계정 코어 서비스

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 5.2, 5.4, 7.3, 7.4, 7.5, TASK T3.1, T3.4, T3.5, T3.21, ADR 006, 012

## 배경

3단계에서 캘린더/연락처(그리고 4단계 메일)는 외부 계정의 토큰과 자격증명을 같이 쓴다. SPEC 7.3은 "토큰 저장/갱신/재동의 감지를 accounts
하나가 맡고, 다른 모듈은 `getAccessToken(accountId)`만 호출한다"고 한다. 그런데 ADR 006/012에 따라 모듈은 DB와 `secrets` 테이블에
직접 접근하지 않고, 모듈끼리 서로의 서버 코드를 부르는 통로도 없다. 또 동기화는 주기 실행(cron)이 필요하고, 캘린더/연락처는 내부
Radicale(ADR 020)에 접속해야 하며, OAuth 리디렉션 주소와 리마인더 시간 계산에 공개 주소/시간대가 필요하다.

## 결정

**연결된 계정은 gateway 코어 서비스로 둔다** (`apps/gateway/src/accounts/`).

- `connected_accounts` 테이블(종류, 이름, 식별자, 기능 `services`, OAuth scope, 공개 설정 `config`, 상태 `ok|reauth|error`).
  토큰은 `secrets`의 `accounts.token:<id>`, 자격증명은 `accounts.cred:<id>`, OAuth 클라이언트는 `accounts.oauth_client:<provider>`에
  마스터 키로 암호화해 둔다. 응답/로그/감사 로그에는 넣지 않는다.
- API는 `/api/accounts`(코어 라우트, 체이닝). 만들기/바꾸기/지우기, OAuth 시작, OAuth 클라이언트 등록은 재인증이 필요하다 (SPEC 6.3, T3.8).
- 화면과 알림 카테고리는 일반 모듈 `modules/accounts`가 맡는다. 알림 카테고리 ID는 모듈 ID 접두사 규칙(ADR 006)에 따라
  SPEC의 `account.reauth` 대신 **`accounts.reauth`**다.
- 6시간마다 `accounts.check` 작업이 리프레시 토큰을 강제로 갱신해 본다. 거절(`invalid_grant`, `invalid_client`, 401)이면 상태를
  `reauth`로 바꾸고 `accounts.reauth` 알림(링크 `/app/accounts?id=…`)을 보낸다. 네트워크/5xx는 `error`로만 표시하고 알리지 않는다.

**`MODULE_SDK_API_VERSION` 3** (v1/v2 모듈은 그대로 동작):

- `ctx.accounts`: `list({kind, service})`, `get`, `getAccessToken(id, {resource})`, `getCredentials(id)`, `reportAuthFailure(id, msg)`,
  `endpoints()`. 토큰을 쓸 수 없으면 `AccountAuthError`. 같은 계정의 동시 갱신은 하나로 합친다.
  Microsoft는 접근 토큰이 리소스(Graph/Outlook)별이라 `resource`로 고른다.
- `ctx.jobs.schedule(name, cron, data?)`와 `ctx.jobs.enqueue(…, { startAfter, singletonKey })` (pg-boss `schedule`/`send` 옵션).
- `ctx.localDav`: 내부 Radicale 홈 URL과 인증 헤더(`X-Remote-User`). compose에 radicale이 없으면 `null`.
- `ctx.publicOrigin()`, `ctx.timezone()`.
- 공통 타입(`AccountInfo`, `AccountCredentials`, 종류별 설정 zod 스키마)은 `@desk/shared`의 `accounts.ts`에 둔다.

## 검토한 대안

- **accounts를 모듈로 두고 모듈 간 서비스 레지스트리(`ctx.services.provide/use`)를 추가**: 타입 안전하게 하려면 캐스팅이 필요하고
  (`no-unsafe-type-assertion` 규칙), DB 접근 금지 원칙을 깨거나 kv에 토큰을 넣어야 한다. 설정/시크릿과 같은 공용 기반이므로 코어가 맞다.
- **토큰을 모듈 kv에 저장**: kv는 암호화하지 않는다. 시크릿은 `secrets`에만 둔다.

## 결과

- 메일(4단계)도 같은 `ctx.accounts`를 쓴다. XOAUTH2용 Outlook 토큰은 `getAccessToken(id, { resource: "outlook" })`.
- 계정이 지워지면 코어가 `accounts/changed` SSE 이벤트를 보낸다. 서버 모듈은 다음 동기화 때 계정이 없음을 보고 정리한다.
- 테스트: `accounts/oauth.test.ts`, `accounts/probes.test.ts`, `routes/accounts.integration.test.ts`(state 1회용/세션 결속,
  재인증 필수, 토큰 암호화, invalid_grant → 알림, 시크릿 비노출).
