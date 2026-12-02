# 1단계 정리: 설치, 인증, 모듈 SDK, 셸, 설정, 알림 코어

완료 기준(TASK): 마법사를 마친 뒤 로그인하고, 더미 모듈 창 2개를 띄우고, 테스트 푸시를 받는다.

## 확인 방법

| 기준                                              | 자동 검증                                                                                                   | 화면                                   |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 설치 마법사 → 로그인                              | `e2e/phase1.spec.ts` 1~2번, `apps/gateway/src/routes/setup.integration.test.ts`, `auth.integration.test.ts` | `docs/screenshots/phase-1/01~07`, `10` |
| 더미 모듈 창 2개 (시계 singleton, 메모장 여러 개) | `e2e/phase1.spec.ts` 3번 (드래그 스냅, 최소화/복원, 새로고침 후 레이아웃 복원)                              | `09-desktop-windows.png`               |
| 테스트 알림 (토스트 + 알림 센터)                  | `e2e/phase1.spec.ts` 4번, `core.integration.test.ts`                                                        | `11`, `12`                             |
| 실제 Web Push 수신 (FCM)                          | `E2E_REAL_PUSH=1 pnpm test:e2e e2e/push.real.spec.ts` (설치된 Chrome, 수동)                                 | `18-real-web-push.png`                 |

E2E는 새로 설치된 인스턴스가 필요하다:

```sh
cd infra && DESK_SETUP_TOKEN=e2e-setup-token-0123456789abcdef docker compose up -d --wait
E2E_SETUP_TOKEN=e2e-setup-token-0123456789abcdef pnpm test:e2e
```

## 구성 요약

- **DB** (T1.1): `owner`, `credentials`, `sessions`, `recovery_codes`, `settings`, `secrets`, `audit_log`, `notifications`, `push_subscriptions`, `notification_prefs` (`packages/db/drizzle/0000_phase1_core.sql`).
- **시크릿** (T1.2~T1.5, ADR 005): 마스터 키 로딩 순서, libsodium XChaCha20-Poly1305(AAD=시크릿 이름), 세션 키/VAPID 자동 생성, 로그 마스킹.
- **설치/인증/보안** (T1.6~T1.31, ADR 007): 1회용 설정 토큰, 마법사 API 영구 잠금, argon2id, 패스키, 복구 코드, 로그인 정책, 재인증(5분), 지수 백오프, 감사 로그, CLI `reset-password`, CSP/HSTS/Origin 검증, IP allowlist, 자체 TLS, Caddy 프로필, HTTP 배너.
- **모듈 SDK** (T1.32~T1.37, ADR 006): `defineModule` / `defineServerModule` / `defineWebModule`, `GET /api/modules`, `/api/modules/<id>/*` 마운트, 웹 레지스트리 lazy 로딩, 더미 모듈 `demo-clock`, `demo-notepad`.
- **설정** (T1.38~T1.42, ADR 010): system/device 범위, 시크릿 분리 암호화 + 재인증 조회, `onSettingsChange`, rjsf 폼 + CSP 안전 검증기, 설정 앱(일반/앱 설정/보안/기기/알림/감사 로그).
- **셸** (T1.43~T1.50, ADR 008, 009): 바탕화면, 작업표시줄, 앱 런처, 창 관리자(드래그/리사이즈/스냅/singleton/레이아웃 복원/에러 바운더리), 사쿠라 테마(라이트/다크), Pretendard, shadcn/ui.
- **알림** (T1.51~T1.61, ADR 011): `notify()`, 카테고리/설정, SSE, 알림 센터, Service Worker, Web Push(VAPID, 410 정리), 채널 정책(활성 탭이면 토스트), tag 묶기, rate limit, 테스트 알림, 플랫폼 점검, pg-boss 발송.

## 남은 일 / 다음 단계로 넘긴 것

- 패스키는 가상 인증기(CDP)로 E2E 검증했다. 실제 기기(Windows Hello, iCloud 키체인 등) 확인은 HTTPS 공개 주소를 구성한 뒤 수동으로 한다.
- 설치 마법사의 선택 단계 중 LLM provider(6단계)와 외부 계정(3단계)은 자리만 있다 (T1.13).
- gateway를 여러 프로세스로 늘리면 rate limit/챌린지/SSE presence를 Postgres로 옮겨야 한다 (ADR 007).
- 메인 번들이 약 720KB(gzip 225KB)다. 코드 분할 점검은 9단계(T9.2).
