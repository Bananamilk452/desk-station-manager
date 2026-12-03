# 018. Google/Microsoft OAuth: scope, 앱 등록, 토큰 만료 (R6)

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 6.4, 7.3, TASK R6, T3.2, T3.3, T3.7, T3.9, ADR 017

## 조사 결과 (2026-12-03)

**Google** ([OAuth 2.0 개요](https://developers.google.com/identity/protocols/oauth2), [웹 서버 앱](https://developers.google.com/identity/protocols/oauth2/web-server))

| 기능            | scope                                               | 분류                                            |
| --------------- | --------------------------------------------------- | ----------------------------------------------- |
| 로그인 식별     | `openid email profile`                              | 기본                                            |
| 메일 (4단계)    | `https://mail.google.com/` (IMAP/SMTP XOAUTH2 필요) | 제한(restricted). `sendAs.list`도 이 scope로 됨 |
| 캘린더          | `https://www.googleapis.com/auth/calendar`          | 민감(sensitive)                                 |
| 연락처 가져오기 | `https://www.googleapis.com/auth/contacts.readonly` | 민감                                            |

- 리프레시 토큰을 받으려면 `access_type=offline`, 매번 받으려면 `prompt=consent`. PKCE(S256)와 client secret을 함께 쓸 수 있다.
- 리디렉션 URI는 HTTPS여야 한다. 예외로 `http://localhost`는 허용된다. 사설 IP의 평문 HTTP는 등록할 수 없다.
- **"테스트" 게시 상태 + 외부 사용자 유형이면 리프레시 토큰이 7일 뒤 만료된다** (`openid/email/profile`만 요청한 경우는 예외).
  그 밖의 만료: 6개월 미사용, 사용자의 접근 취소, Gmail scope가 있을 때 비밀번호 변경, 클라이언트당 100개 초과.
- "프로덕션"으로 게시하면 7일 만료가 없다. 검증을 받지 않은 앱은 동의 화면에 "확인되지 않은 앱" 경고가 나오고 사용자 100명 제한이
  있지만, 본인 혼자 쓰는 설치형에는 문제가 없다 ("고급 → (안전하지 않음)으로 이동"으로 진행).

**Microsoft** (Microsoft identity platform v2.0)

- 엔드포인트 `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/{authorize,token}`. 개인 계정만이면 `consumers`, 회사/학교만이면
  `organizations`, 둘 다 `common`.
- 리프레시 토큰은 `offline_access` scope가 있어야 나오고, 쓸 때마다 새로 발급되며(회전) 기본 90일 미사용 시 만료된다.
- 접근 토큰 하나는 리소스 하나에만 유효하다. 캘린더/연락처는 Graph(`Calendars.ReadWrite`, `Contacts.Read`), 메일은 Outlook
  (`https://outlook.office.com/IMAP.AccessAsUser.All`, `SMTP.Send`). 동의는 한 번에 받고, 토큰은 같은 리프레시 토큰으로 리소스별로 받는다.

## 결정

1. **사용자가 직접 OAuth 클라이언트를 등록**해 ID/Secret을 넣는다 (설치형). 연결된 계정 앱에 단계별 안내와 복사 가능한 리디렉션 URI
   (`<공개 주소>/oauth/callback`)를 보여 준다. Secret은 암호화 저장하고 다시 보여 주지 않는다.
2. **한 번에 여러 scope**: 사용자가 메일/캘린더/연락처를 골라 한 번의 동의로 받는다. 실제 허용된 scope(토큰 응답 `scope`)로 계정 기능을 정한다.
3. **흐름**: Authorization Code + PKCE(S256) + state. state는 32바이트 무작위, 1회용, 시작한 세션에 묶이고 10분 뒤 만료(메모리).
   OAuth 시작은 재인증이 필요하다.
4. **콜백은 SPA 페이지 `/oauth/callback`**이 받고, 같은 출처에서 `POST /api/accounts/oauth/complete`로 code/state를 넘긴다. 세션 쿠키가
   `SameSite=Strict`라 Google에서 돌아오는 최상위 이동에는 쿠키가 붙지 않지만, 그 페이지가 보내는 같은 출처 요청에는 붙는다.
   그래서 인증 없는 API를 따로 열지 않아도 된다. 팝업이면 `postMessage`로 원래 창에 알리고 닫는다.
5. **HTTPS가 아니면(공개 주소가 https:// 또는 localhost가 아니면) OAuth를 끈다** (T3.7). 화면에 이유와 6.4절 구성 방법을 안내한다.
6. **토큰 갱신**은 만료 60초 전부터, 요청 시점에 한다. 6시간마다 점검 작업이 강제로 갱신해 7일 만료/취소를 미리 잡는다 (ADR 017).
7. 라이브러리 없이 fetch로 구현한다(엔드포인트 2개, 응답은 zod 검증). 운영 기본값은 실제 Google/Microsoft 주소이고, E2E에서만
   `OAUTH_*`/`*_API_BASE` 환경변수로 목 서버를 가리킨다.

## Google "테스트" 상태 대응 (T3.9)

설치 문서(`docs/accounts.md`)와 앱 안내에 다음을 적는다.

- OAuth 동의 화면을 만든 뒤 **"앱 게시" → 프로덕션**으로 바꾼다. 검증 신청은 하지 않아도 된다.
- 테스트 상태로 두면 7일마다 `accounts.reauth` 알림이 오고, 연결된 계정 앱에서 "다시 연결"을 눌러야 한다.
- Workspace(회사) 계정은 관리자가 서드파티 앱 접근을 막았을 수 있다 (`admin_policy_enforced`).

## 결과

- 실제 계정 연동 검증은 사용자가 공개 도메인/HTTPS를 정한 뒤(SPEC 12절 Q1, Q2) 해야 한다. 개발 중에는 목 서버로만 확인한다 (SPEC 10절 8항).
- 리프레시 토큰 회전(Microsoft)은 갱신 응답에 새 값이 있으면 저장한다.
