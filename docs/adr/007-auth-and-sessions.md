# 007. 인증과 세션: 자체 구현 (better-auth 미사용)

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 5.4, 6.2, 6.3, 6.4, TASK T1.6~T1.27

## 배경

단일 사용자용 설치형 서비스의 로그인/세션/재인증/설치 마법사가 필요하다. 구현 도중 better-auth(1.7.29, 2026-11 릴리스, passkey 플러그인 포함) 도입을 검토했고, 사용자와 논의해 자체 구현을 유지하기로 했다(2026-12-02).

## better-auth 검토 결과

잘 맞는 부분: DB 세션/쿠키, 세션 목록과 폐기, 이메일+패스워드(해시 함수 교체로 argon2id 가능), 기본 rate limit, simplewebauthn 기반 passkey 플러그인.

맞지 않는 부분 (문서/소스 확인):

| 요구 (SPEC)                                                  | better-auth                                         |
| ------------------------------------------------------------ | --------------------------------------------------- |
| 단일 owner, 이메일/아이디 없음, 설치 후 가입 차단, 설정 토큰 | 이메일 있는 user 모델                               |
| `password_and_passkey` (패스키를 2단계로)                    | twoFactor 플러그인은 TOTP/OTP/백업 코드만           |
| 재인증(step-up) 5분 유효                                     | `freshAge`는 세션 **생성 시각** 기준                |
| 마법사에서 정한 공개 주소로 RP ID가 바뀜                     | `rpID`/`origin`은 기동 시 고정 설정                 |
| 복구 코드 로그인                                             | 백업 코드는 2FA 흐름 안에서만                       |
| 요청별 Secure 쿠키 판단                                      | 고정 설정                                           |
| `{ error: { code, message } }`, `hc<AppType>`                | 자체 핸들러/에러 형식/클라이언트                    |
| `owner`/`credentials`/`recovery_codes` 테이블                | `user`/`account`/`session`/`verification`/`passkey` |

어려운 부분 대부분을 결국 직접 구현해야 하므로 얻는 것이 작다고 판단했다.

## 결정

- 검증된 프리미티브 위에 흐름만 직접 구현한다: `@node-rs/argon2` 2.2.2(argon2id, m=19456KiB t=2 p=1), `@simplewebauthn/server` 14.1.0 / `@simplewebauthn/browser` 14.0.0, libsodium(ADR 005).
- **설치 마법사**: 기동 시 1회용 설정 토큰을 로그와 `CONFIG_DIR/setup-token`(0600)에 출력. 토큰 확인 후 2시간짜리 서명 쿠키(`desk_setup`)로 단계를 진행. 완료하면 토큰을 폐기하고 `/api/setup/*`은 영구히 410(`SETUP_LOCKED`). 설치 전에는 다른 API가 409(`SETUP_REQUIRED`).
- **패스워드**: 길이 중심(grapheme 기준 12~256자, 같은 문자 반복 금지), NFC 정규화 후 argon2id. 계정 존재 여부와 상관없이 비슷한 시간이 걸리게 더미 검증을 한다.
- **패스키**: discoverable credential(resident key required). RP ID = 실효 origin의 호스트명. 실효 origin은 공개 주소와 같은 호스트면 공개 주소, localhost 접속이면 접속 origin. 챌린지는 서버 메모리의 1회용 저장소(5분)에 두고 쿠키에는 핸들만 담는다. 보안 컨텍스트가 아니면 이유와 함께 거부한다.
- **세션**: 쿠키에는 32바이트 무작위 토큰, DB의 세션 ID는 `HMAC(세션 키, 토큰)`. 30일 절대 만료 + 7일 유휴 만료. 쿠키는 `HttpOnly; SameSite=Strict; Path=/`이고, `Secure`는 HTTPS 또는 localhost일 때 켠다. 평문 HTTP LAN 접속에서는 브라우저가 Secure 쿠키를 저장하지 않으므로 끈다(대신 상단 배너로 경고, SPEC 6.4).
- **로그인 정책**: `passkey_or_password`(기본), `password_and_passkey`(패스워드 성공 → 5분 서명 쿠키 → 패스키). 마지막 패스키는 이 정책에서 지울 수 없다.
- **재인증**: `sessions.reauth_at`을 갱신하고 5분 유효. 로그인 직후는 재인증 상태. 패스키가 있으면 패스키 우선. 시크릿 조회, 패스키 추가/삭제, 정책/패스워드/공개 주소 변경, 복구 코드 재발급에 적용한다.
- **복구 코드**: 혼동 문자를 뺀 10자리 × 10개, argon2id 해시 저장, 1회용. 사용하면 `security.recovery_used` 알림.
- **브루트포스**: IP 키와 계정 키에 동시에 적용하는 지수 백오프(무료 4회 → 1초부터 2배, 최대 15분) + 분당 10회 제한. 단일 gateway 프로세스라 메모리에 둔다(재시작 시 초기화). 5회마다 `security.login_failed` 알림, 모든 시도는 감사 로그.
- **CLI**: `pnpm cli reset-password` — 터미널 입력을 숨기거나 stdin으로 받아 패스워드를 바꾸고 모든 세션을 끊는다.
- **보안 공통**: CSP(`script-src 'self'`, `unsafe-eval` 없음), X-Frame-Options DENY, nosniff, COOP/CORP, HTTPS일 때만 HSTS. 상태 변경 요청은 Origin(없으면 `Sec-Fetch-Site: same-origin`)이 자기 origin 또는 공개 주소와 같아야 한다. IP allowlist(기본 사설망/루프백, `node:net` BlockList)는 정적 파일까지 모든 요청에 적용하고, 자기 IP가 빠지는 값은 저장을 거부하며, `IP_ALLOWLIST` 환경변수로 덮어쓸 수 있다. `TRUST_PROXY=true`일 때만 X-Forwarded-* 를 믿고, XFF는 가장 오른쪽 값을 쓴다.

## 결과

- 보안 민감 로직은 단위/통합 테스트로 덮는다(`apps/gateway/src/**/*.test.ts`, `TEST_DATABASE_URL`이 있으면 DB 통합 테스트 포함).
- 다중 사용자나 소셜 로그인을 넣게 되면 better-auth를 다시 검토한다. 3단계 외부 계정 OAuth는 로그인이 아니라 토큰 보관이므로 이 결정과 무관하다.
- gateway를 여러 프로세스로 늘리면 rate limit과 챌린지 저장소를 Postgres로 옮겨야 한다.
