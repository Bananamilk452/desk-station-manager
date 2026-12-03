# 3단계 정리: accounts + calendar + contacts

완료 기준(TASK): Google 일정이 양방향으로 반영되고, `.vcf`/CardDAV 가져오기가 된다.

실제 Google 계정 대신 테스트용 목 서버(`e2e/mock-google`, `infra/compose.e2e.yaml`)로 검증했다 (SPEC 10절 8항).
실제 계정 연동은 공개 도메인/HTTPS가 정해진 뒤(SPEC 12절 Q1, Q2) [accounts.md](accounts.md)대로 확인한다.

## 확인 방법

| 기준                                                                          | 자동 검증                                                                                 | 화면 (`docs/screenshots/phase-3/`) |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------- |
| OAuth 앱 등록 → Google 연결(팝업 동의, 여러 scope 한 번에) → 토큰 갱신        | `e2e/phase3.spec.ts` 1번, `routes/accounts.integration.test.ts`, `accounts/oauth.test.ts` | `01`~`05`                          |
| Google 일정 표시, 웹 → Google 쓰기, Google → 웹 증분 동기화, 반복 회차 수정   | `e2e/phase3.spec.ts` 2번, `calendar/server/service.test.ts`                               | `06`~`09`                          |
| DAV 앱 비밀번호(재인증), 폰(CardDAV/CalDAV)에서 쓴 것이 웹에, 웹 → 폰         | `e2e/phase3.spec.ts` 4번, `routes/accounts.integration.test.ts`(프록시)                   | `10`                               |
| `.vcf` 가져오기(중복 감지/병합 미리보기), Google 연락처 가져오기, 중복 합치기 | `e2e/phase3.spec.ts` 5번, `contacts/server/contacts.test.ts`                              | `11`~`14`                          |
| 리마인더 알림 (작업 큐 스케줄 → 토스트/알림 센터)                             | `e2e/phase3.spec.ts` 6번, `service.test.ts`                                               | `15`                               |
| 🔒 OAuth state/PKCE, 토큰 암호화, 재인증, DAV 인증/헤더 위조/잠금             | `oauth.test.ts`, `probes.test.ts`, `dav/dav.test.ts`, `accounts.integration.test.ts`      | -                                  |
| 반복/예외/시간대(DST, 비IANA TZID)                                            | `calendar/server/ical.test.ts` (TZ=UTC/America/New_York/Asia/Seoul에서 통과)              | -                                  |

E2E는 새로 설치된 스택에서 1 → 2 → 3단계 순서로 돌린다 (`playwright.config.ts`의 `workers: 1`):

```sh
cd infra && DESK_SETUP_TOKEN=e2e-setup-token-0123456789abcdef docker compose -f compose.yaml -f compose.e2e.yaml up -d --wait
cd .. && E2E_SETUP_TOKEN=e2e-setup-token-0123456789abcdef E2E_SMB=1 pnpm test:e2e
```

캘린더/연락처의 Radicale 왕복 단위 테스트는 `TEST_RADICALE_URL`이 있을 때 돈다
(`docker build -t desk-station-radicale:local services/radicale && docker run -p 5232:5232 desk-station-radicale:local`).

## 구성 요약

- **모듈 SDK v3 / 연결된 계정 코어** (ADR 017): `connected_accounts` 테이블, 토큰/자격증명/OAuth 클라이언트는 `secrets`에 암호화.
  `ctx.accounts`(`getAccessToken`, `getCredentials`, `reportAuthFailure`…), `ctx.jobs.schedule`, `ctx.localDav`, `ctx.publicOrigin`, `ctx.timezone`.
  6시간마다 리프레시 토큰 점검 → `accounts.reauth` 알림.
- **OAuth** (T3.2~T3.9, ADR 018): Authorization Code + PKCE(S256) + 1회용·세션 결속 state, 여러 scope 한 번에, HTTPS/localhost가 아니면 비활성,
  SPA 콜백(`/oauth/callback`, SameSite=Strict 쿠키 유지), 팝업 결과는 BroadcastChannel(셸의 COOP 때문에 opener가 끊긴다).
  IMAP/SMTP/CalDAV/Mailgun 연결 테스트는 로그인까지 직접 확인(메일 라이브러리 선택은 4단계 R8로 남김).
- **Radicale / DAV** (T3.10~T3.13, ADR 020): `services/radicale`(내부 전용, `dav-data` 볼륨), `/dav/*` 프록시(Basic + 앱 비밀번호,
  `X-Remote-User`는 gateway만 붙임, 경로 제한, 실패 백오프), 앱 비밀번호는 HMAC만 저장. 안내: [dav.md](dav.md).
- **캘린더** (T3.14~T3.24, ADR 019, 022): 벽시계 + IANA 시간대 모델, ical.js 반복 계산, 원본 보존 쓰기, 로컬/Google/CalDAV/ICS/Outlook(Graph calendarView delta) provider,
  5분 동기화 + 1분 리마인더(pg-boss cron), FullCalendar v7(사쿠라 테마 연결), 캘린더별 표시/색상/기본 캘린더, ICS 구독.
- **연락처** (T3.25~T3.33, ADR 021): Radicale 주소록 원본, vCard 3/4 ↔ JSON(보존 쓰기), E.164 정규화, `.vcf`/CSV/Google People/CardDAV 가져오기,
  중복 감지와 병합 미리보기, 기존 중복 합치기, 조회 API·검색 소스·에이전트 도구.

## 새 의존성

ADR 019(`ical.js`, `tsdav`, `@fullcalendar/react` + `temporal-polyfill`), ADR 021(`libphonenumber-js`, `papaparse`)에 선택 이유와 버전을 적었다.
모두 정확한 버전으로 고정했다. `rrule`은 3년간 릴리스가 없어 쓰지 않았다. Radicale은 PyPI 3.9.2를 이미지에서 고정 설치한다.

## 남은 일 / 다음 단계로 넘긴 것

- Outlook 캘린더는 동기화 기간(1년 전~2년 뒤) 밖의 회차를 보여 주지 않는다 (ADR 022).
- **R7 KDE Connect 연락처**: 8단계로 미룸 (ADR 021). 가져오기/병합 흐름은 재사용한다.
- 실제 Google/Microsoft 계정 검증: SPEC 12절 Q1(공개 주소), Q2(외부 서비스 목록) 답변 후.
- 연락처 사진 표시/편집, 일정 참석자 편집/초대 메일은 범위 밖 (4단계 메일 이후 검토).
- 일정/연락처는 모듈 kv와 메모리에 캐시한다. 수만 건이 되면 전용 테이블로 옮긴다.
