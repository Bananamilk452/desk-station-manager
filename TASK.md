# Personal Web Desktop: 작업 목록 (TASK)

> `SPEC.md`(v7)를 기준으로 만든 구현 작업 목록입니다.
> - 작업 ID 형식: `T<단계>.<번호>` (예: `T2.14`). 커밋/PR에 ID를 적습니다.
> - `🔍` 표시는 SPEC의 `[확인 필요]` 항목입니다. 구현 전에 조사하고 `docs/adr/NNN-title.md`에 기록합니다. 해결이 안 되면 멈추고 사용자에게 질문합니다.
> - `🔒` 표시는 보안 민감 작업입니다. 단위 테스트 없이 머지하지 않습니다 (SPEC 10절 4항).
> - 모든 PR은 `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`를 통과해야 합니다.
> - 각 단계는 독립적으로 배포할 수 있어야 하고, 단계를 마칠 때 `docs/`에 결정 사항을 남깁니다.

---

## 사용자 확인 사항 (SPEC 12절)

구현 전에 답을 받아야 하는 항목입니다. 답변은 `docs/decisions.md`에 기록합니다.

- [x] Q1. 공개 주소/도메인 계획 (HTTPS, OAuth, 패스키가 이것에 의존) → 3, 4단계 전까지
- [x] Q2. 사용할 외부 서비스 목록 (Gmail, Outlook, Google Calendar, 회사 계정 여부) → 3단계 전까지
- [x] Q3. Mailgun 사용 방식: Gmail 별칭 경유 유지 vs 직접 발송 전환 → 4단계 전까지
- [x] Q4. 메일 변경(읽음/삭제)을 원본 서버에 반드시 반영해야 하는지 → 4단계 전까지
- [x] Q5. 할 일을 폰 할 일 앱(DAVx⁵ + tasks.org 등)과 동기화해야 하는지 (R21 저장소 결정) → 10단계 전까지 (답: 하지 않음, Postgres만)
- [x] Q6. 백업 저장 위치 (별도 디스크, NAS(SFTP), S3 호환 등) → 14단계 전까지 (답: S3 호환 클라우드)
- [x] Q7. 공유 링크를 사설망 밖에서 받게 할 계획이 있는지 (공유 경로 허용 대역) → 11단계 전까지 (답: 인터넷 공개를 기본으로, 공유 경로만 별도 허용 대역)
- [x] Q8. 사용하는 폰 종류 (안드로이드 공유 타깃 / iOS 단축어 중 먼저 검증할 것) → 13단계 전까지 (답: 둘 다)

## 사전 조사 (SPEC 11절)

각 항목의 결과는 ADR로 남깁니다. "필요 시점" 이전에 끝내야 합니다.

| ID | 조사 항목 | 관련 절 | 필요 시점 |
|---|---|---|---|
| R1 ✅ | oxlint(타입 인식 규칙, `no-restricted-imports`)와 oxfmt의 성숙도/지원 범위 (ADR 001) | 3 | 0단계 |
| ~~R2~~ | ~~pg_bigm의 현재 Postgres 버전 호환과 이미지 빌드 방법~~ (Meilisearch 전용 결정으로 불필요, ADR 002) | 7.7 | - |
| R3 ✅ | pg-boss 유지보수 상태 (대안 포함) (ADR 003) | 3 | 0단계 |
| R4 ✅ | Web Push 브라우저/iOS 지원 현황, 내부망 HTTPS(Caddy DNS-01) 구성 (ADR 011) | 6.4, 7.11 | 1단계 |
| R5 ✅ | 창 관리자 참고 구현(daedalOS, Puter) 라이선스 (ADR 009) | 7.15 | 1단계 |
| R6 ✅ | Gmail/Outlook/Google Calendar OAuth scope, 개인용 앱 등록 절차, "테스트" 상태 리프레시 토큰 만료 정책 (ADR 018) | 7.3 | 3단계 |
| R7 ✅ | KDE Connect 연락처 플러그인 접근 방법 (연락처 가져오기 경로 1). 3단계에서 8단계로 미룸 (ADR 021) (ADR 040: `synchronizeRemoteWithLocal` + `localCacheSynchronized`, 내용은 `~/.local/share/kpeoplevcard/kdeconnect-<id>/*.vcf` 캐시) | 7.5, 7.13 | 3단계(해당 경로는 8단계로 미뤄도 됨) |
| R8 ✅ | mbsync 양방향 플래그 동기화 vs ImapFlow 직접 구현 → ImapFlow (ADR 023) | 7.6 | 4단계 |
| R9 ✅ | Gmail API/SMTP로 별칭(Mailgun SMTP 연결) 발송 시 실제 라우팅과 보낸편지함 저장 여부, `sendAs.list` scope (ADR 025: 문서 + 목 E2E 확인, 실계정 최종 확인 절차는 `docs/mail.md`) | 7.6 | 4단계 |
| R10 ✅ | Meilisearch 한국어 토크나이저 지원 범위, 공식 이미지 포함 여부 (ADR 026: 공식 이미지에 lindera + ko-dic 포함, 부분 일치/초성 보완) | 7.7 | 5단계 |
| R11 ✅ | `chrono-node` 한국어 지원 범위와 자체 파서 보완 방안 (ADR 028: 2.10.3에 ko 없음 → 자체 한국어 파서 + chrono en) | 7.8 | 5단계 |
| R12 ✅ | AI SDK 현재 provider 목록, 커뮤니티 provider 패키지명, usage/미들웨어 API (ADR 034: `ai` 7.0.188, 공식 21개 + openai-compatible + openrouter/ollama, V4 usage/미들웨어) | 7.9 | 6단계 |
| R13 ✅ | LLM 모델 가격 데이터 출처와 라이선스 (ADR 034: models.dev MIT, 48개 모델 스냅샷) | 7.9 | 6단계 |
| R14 ✅ | 호스트 지표 수집 방법 (`systeminformation` 등, 컨테이너 내부에서의 정확도) (ADR 039: /proc·statfs 직접 읽기, 호스트 커널 값·cgroup 미반영, 컨테이너별은 Docker stats) | 7.14 | 7단계 |
| R15 ✅ | KDE Connect 헤드리스 구동, D-Bus 인터페이스 (ADR 040: Debian trixie 25.04.2를 `dbus-run-session`으로, 클립보드는 Xvfb + xclip, D-Bus 표, 실제 데몬 + 가짜 폰으로 확인) | 7.13 | 8단계 |
| R16 ✅ | agentskills.io 사양, Hermes Agent 스킬 구조/라이선스/이식 후보 (ADR 030) | 7.10.2 | 6단계 |
| R17 ✅ | (원격 6단계 완료: ADR 031/035, stdio 7단계 완료: ADR 038, WS 브리지 + 사용자 정의 transport 동작 확인) `@ai-sdk/mcp` 클라이언트 API (ADR 031: 확인됨), stdio를 terminal 컨테이너로 잇는 사용자 정의 transport 동작 (7단계 구현 전 확인) | 7.10.3 | 6단계(원격), 7단계(stdio) |
| R18 ✅ | 문서 생성 한국어 글꼴: reportlab TTF(Pretendard) 등록, LibreOffice 렌더링 글꼴 (ADR 033: 방식 확정, 실제 렌더링은 구현 시 테스트). TS `docx`/`pdfmake` 안은 폐기 (ADR 037: reportlab Pretendard TTF, LibreOffice Noto CJK 렌더링/추출 확인. PDF 양식 필드 한글은 불가) | 7.10.4 | 6단계 |
| R20 ✅ | Hermes `microsoft-office`/`pdf` 스크립트 구조, 의존성/라이선스 (ADR 033: 확인됨), 스크립트별 CLI/JSON 스펙 → zod 매핑 (구현 시) (ADR 037: Hermes 2ce45c3, 30개 도구 계약 `tools.json`) | 7.10.4 | 6단계 |
| R19 ✅ | Hindsight: OSS API 인증, LLM 프록시에 필요한 OpenAI API 범위, RAM/이미지 크기, 오프라인 모델, pgvector 이미지/백업, 한국어 품질 (ADR 032) (ADR 036: API 키 인증, chat/completions json_object/json_schema만, 이미지 1.84GB/RAM 2.2GB, hs-embed-1 첫 기동 다운로드, pgvector 0.8.7-pg18) | 7.10.5 | 6단계 |
| R21 ✅ | 할 일 저장소: Postgres 원본 vs Radicale VTODO(폰 동기화), 하위 작업/칸반 순서 표현 (Q5 답변 반영) (ADR 043: Postgres 원본, 폰 동기화 없음, 실수 position, 깊이 3) | 7.16 | 10단계 |
| R22 ✅ | 버전 저장소: 전체 파일 해시 vs 청크 중복 제거(FastCDC), 압축 방식(zstd 등), diff 라이브러리 (ADR 046: 파일 단위 SHA-256 + node:zlib zstd, 자체 줄 diff 재사용) | 7.18 | 11단계 |
| R23 ✅ | 자동화: pg-boss 스케줄의 cron/시간대 처리 범위, 웹훅 서명 방식(HMAC 헤더 형식) (ADR 050: pg-boss 12.40.1 `schedule(name, cron, data, { tz, key })`, cron-parser 5.10.7로 검증/DST, 웹훅은 해시 시크릿 또는 `X-Desk-Signature: sha256=HMAC("<ts>.<본문>")` ±5분 + GitHub 형식) | 7.20 | 12단계 |
| R24 ✅ | 대시보드 그리드 라이브러리 (터치, 리사이즈, 유지보수 상태) (ADR 051: react-grid-layout 2.4.0, MIT, 2026-12 릴리스, 터치 지원) | 7.21 | 12단계 |
| R25 ✅ | Web Share Target 브라우저별 지원 범위, Service Worker 가로채기와 `SameSite=Strict` 쿠키, iOS 단축어 요청 형식 (ADR 053: Chromium 계열만(Firefox/Safari 미지원), SW가 받아 IndexedDB 보관 → 쿠키 불필요, 단축어 POST + Bearer + JSON/양식) | 7.15.2 | 13단계 |
| R26 ✅ | 백업: restic 대상(로컬/SFTP/S3/REST)과 암호 관리, 단일 아카이브 형식, 서비스 정지 없이 가능한 복원 범위 (ADR 054: restic 0.20.0 UID 1000 읽기 전용 컨테이너, 암호 하나 + 재인증 + 따로 보관 확인, 아카이브 = 평문 매니페스트 + 스냅샷 하나만 든 restic 저장소 tar, DB는 한 트랜잭션 복원 + gateway 볼륨 교체 + 설치별 토큰 유지, 나머지는 CLI) | 7.22 | 14단계 |
| R27 ✅ | 업그레이드/롤백: 호스트 스크립트 vs 업데이터 컨테이너(Docker 쓰기 권한), 이미지 태그/다이제스트 고정 (ADR 055: 호스트 스크립트만, GHCR semver 태그 + `DESK_VERSION`, 이미지 ID 기록 후 다시 붙이기, 마이그레이션 전 덤프로 DB 롤백) | 7.22 | 14단계 |
| R28 ✅ | 에이전트 웹 검색 백엔드: SearXNG 이미지/JSON API/설정 키, 상용 API(Exa) 인증·응답·가격, 공급자 내장 도구 적합성 (ADR 061: SearXNG `2026.12.6-410179429` 기본 + Exa REST(키 필수) 선택, 키 없는 MCP·공급자 내장 제외) | 7.10.1 | T12.26 전 |

---

## 0단계: 모노레포 골격

**완료 기준**: `docker compose up`으로 빈 셸이 열리고 CI가 통과한다.

### 레포/도구
- [x] T0.1 pnpm workspaces + Turborepo 초기화 (`apps/*`, `packages/*`, `modules/*`, `services/*`)
- [x] T0.2 TypeScript 공통 설정 (strict, `any` 금지, project references 또는 경로 별칭)
- [x] T0.3 oxlint 설정과 `pnpm lint` 스크립트 (R1 결과 반영, 타입 인식 규칙 여부)
- [x] T0.4 `@ai-sdk/*` provider와 LLM 벤더 SDK를 `packages/llm` 밖에서 import 금지 (oxlint `no-restricted-imports`, 안 되면 CI 검사 스크립트)
- [x] T0.5 oxfmt 설정과 `pnpm format`, `pnpm format:check` 스크립트 (R1 결과 반영)
- [x] T0.6 Vitest 설정 (워크스페이스 단위), `pnpm test`, `pnpm typecheck`
- [x] T0.7 Playwright 골격 (핵심 흐름 전용)
- [x] T0.8 CI 워크플로: typecheck, lint, format:check, test, 이미지 빌드
- [x] T0.9 `AGENTS.md` 작성 (SPEC 10절 코딩 규칙 요약), `docs/adr/` 템플릿과 `000-record-architecture-decisions.md`
- [x] T0.10 Conventional Commits 규칙 안내 (선택: commitlint)

### 패키지 골격
- [x] T0.11 `packages/shared`: 에러 형식 `{ error: { code, message } }`, 에러 코드 enum, 공통 zod 스키마
- [x] T0.12 `packages/db`: Drizzle 설정, 마이그레이션 디렉터리, 기동 시 자동 마이그레이션 실행 함수
- [x] T0.13 `packages/module-sdk`, `packages/llm`, `packages/ui`: 빈 패키지와 export 골격
- [x] T0.14 환경변수 zod 스키마와 로더 (`PUBLIC_ORIGIN`, 포트, `TLS_CERT`/`TLS_KEY`, DB URL 등)

### 앱 골격
- [x] T0.15 `apps/gateway`: Hono + `@hono/node-server`, `/api/health`, `AppType` export, 정적 웹 서빙
- [x] T0.16 `apps/web`: React + Vite + TanStack Router/Query + Zustand + Tailwind + Radix, 빈 바탕화면
- [x] T0.17 `hc<AppType>` 클라이언트 연결 확인 (health 호출)

### 인프라
- [x] T0.18 Postgres: 공식 `postgres` 이미지 사용 (커스텀 이미지 없음, ADR 002), 마이그레이션 실행 통합 테스트
- [x] T0.19 작업 큐 설정 (R3 결과에 따라 pg-boss 또는 대안), gateway 프로세스 안에서 워커 시작
- [x] T0.20 `infra/compose.yaml` 골격: gateway, postgres, `internal` 네트워크, 볼륨 정의
- [x] T0.21 `infra/compose.dev.yaml`: gateway/web 핫리로드
- [x] T0.22 `infra/.env.example` (포트, 공개 주소만 필수)
- [x] T0.23 gateway 멀티스테이지 Dockerfile (Node LTS, 네이티브 모듈 빌드 가능)

---

## 1단계: 설치, 인증, 모듈 SDK, 셸, 설정, 알림 코어

**완료 기준**: 마법사를 마친 뒤 로그인하고, 더미 모듈 창 2개를 띄우고, 테스트 푸시를 받는다.

### DB 스키마
- [x] T1.1 테이블: `owner`, `credentials`, `sessions`, `recovery_codes`, `settings`, `secrets`, `audit_log`, `notifications`, `push_subscriptions`, `notification_prefs`

### 시크릿/키 관리
- [x] T1.2 🔒 마스터 키 로딩: 환경변수 → Docker secret → 없으면 생성해 config 볼륨 파일에 저장 (권한 0600)
- [x] T1.3 🔒 시크릿 암호화/복호화 유틸 (`libsodium` 또는 `age`, ADR로 선택)
- [x] T1.4 🔒 세션 키, VAPID 키 최초 기동 시 자동 생성과 암호화 저장
- [x] T1.5 🔒 로그/에러/응답에서 시크릿 마스킹 (로거 redact 설정, 테스트)

### 최초 실행 마법사 (6.2)
- [x] T1.6 🔒 1회용 설정 토큰 생성과 로그 출력, 검증 API
- [x] T1.7 `/api/setup/*` 라우트, 설치 완료 후 영구 잠금 (🔒 테스트)
- [x] T1.8 기본 정보 단계: 언어, 시간대, `PUBLIC_ORIGIN`, HTTPS 여부 검사 결과 표시
- [x] T1.9 🔒 패스워드 설정: 최소 12자 정책, argon2id 해시 (`@node-rs/argon2`)
- [x] T1.10 🔒 패스키 등록 (`@simplewebauthn/*`), 보안 컨텍스트가 아니면 이유 설명 후 건너뛰기
- [x] T1.11 🔒 복구 코드 발급: 1회 표시, 해시 저장
- [x] T1.12 마스터 키 백업 경고, SMB 445 인터넷 포워딩 금지 경고
- [x] T1.13 선택 단계 자리 (LLM provider, 외부 계정, 알림 허용): 이후 단계에서 연결
- [x] T1.14 마법사 UI (설치 전에는 마법사만 열리도록 라우팅)

### 인증/세션 (6.3)
- [x] T1.15 🔒 인증 미들웨어: 기본 전 라우트 인증, 예외(`/api/setup/*` 설치 전, 로그인 경로)
- [x] T1.16 🔒 패스워드 로그인, 패스키 로그인
- [x] T1.17 🔒 로그인 정책 `passkey_or_password`(기본) / `password_and_passkey`
- [x] T1.18 🔒 세션: 서버 측 저장, HttpOnly + Secure + SameSite=Strict 쿠키
- [x] T1.19 기기(세션) 목록과 원격 로그아웃 UI/API
- [x] T1.20 🔒 재인증(step-up) 미들웨어와 UI (패스키 우선, 없으면 패스워드). 유효 시간 정책
- [x] T1.21 🔒 브루트포스 방어: IP/계정 단위 지수 백오프, 로그인 rate limit
- [x] T1.22 로그인 시도 감사 로그, 실패 누적 시 알림 (알림 코어 완성 후 연결)
- [x] T1.23 🔒 복구 코드 로그인
- [x] T1.24 🔒 CLI `pnpm cli reset-password`
- [x] T1.25 패스키 관리 화면 (추가/삭제), RP ID와 공개 주소 변경 경고

### 보안 공통 (6.4)
- [x] T1.26 🔒 보안 헤더 (CSP, HSTS 등), Origin 검증
- [x] T1.27 🔒 IP allowlist (기본: 사설망) 설정
- [x] T1.28 gateway 자체 TLS (`TLS_CERT`, `TLS_KEY`) 옵션
- [x] T1.29 🔍 compose `caddy` 선택 프로필과 `Caddyfile.example` (R4: 내부망 DNS-01)
- [x] T1.30 HTTP 접속 시 기능 제한 배너 (패스키, 푸시, 계정 연동 비활성)
- [x] T1.31 감사 로그 서비스 (`audit_log` 기록 API, 조회 화면은 설정에)

### 모듈 SDK (5.2)
- [x] T1.32 `ModuleManifest` 타입, `defineModule()`, `ActionDef`/`SearchSourceDef`/`NotificationCategoryDef`/`AgentToolDef`/`HealthStatus` 인터페이스
- [x] T1.33 Gateway 모듈 로더: 라우트 마운트, 설정 스키마/검색 소스/알림 카테고리/에이전트 도구 등록
- [x] T1.34 `GET /api/modules`: 직렬화 가능한 매니페스트 부분 반환
- [x] T1.35 웹 쪽 모듈 레지스트리: `app.entry` lazy 로딩 연결
- [x] T1.36 더미 모듈 2개 (창 동작 검증용)
- [x] T1.37 ADR: 매니페스트는 안정 계약, 변경 시 ADR 필요

### 설정 서비스 (5.3)
- [x] T1.38 `system` / `device` 범위 설정 저장/조회 API (zod 검증)
- [x] T1.39 시크릿 필드 분리 저장 (`secrets` 테이블, 암호화), 시크릿 조회는 재인증 필요
- [x] T1.40 `onSettingsChange` 훅 호출
- [x] T1.41 JSON Schema 기반 폼 자동 생성 (`@rjsf/core` 또는 JSON Forms, ADR로 선택)
- [x] T1.42 `modules/settings`: 설정 앱 (모듈별 설정, 보안, 세션, 감사 로그)

### 셸 UI (7.15)
- [x] T1.43 바탕화면, 작업표시줄 (실행 중 창, 알림 아이콘), 앱 런처
- [x] T1.44 🔍 창 관리자 Zustand 스토어: 위치/크기/z-index/최소화/최대화/포커스 (R5)
- [x] T1.45 드래그/리사이즈 (`react-rnd` 또는 pointer 이벤트), 가장자리 스냅
- [x] T1.46 `singleton` 앱 처리, 작업표시줄 연동
- [x] T1.47 레이아웃 복원 (`device` 설정)
- [x] T1.48 앱별 `React.lazy` 분할 로딩, 창 단위 에러 바운더리
- [x] T1.49 다크/라이트 테마
- [x] T1.50 `packages/ui` 공용 컴포넌트 (버튼, 다이얼로그, 토스트, 폼 등)

### 알림 코어 (7.11)
- [x] T1.51 `notify({ category, title, body, link, actions?, severity })` 서비스
- [x] T1.52 매니페스트의 알림 카테고리 등록, `notification_prefs` (카테고리별 on/off, 채널)
- [x] T1.53 SSE 채널 (`streamSSE`): 앱이 열려 있으면 실시간 토스트
- [x] T1.54 알림 센터 UI (읽음/삭제/필터)
- [x] T1.55 Service Worker (Push 처리, 알림 클릭 시 딥링크, 액션 버튼)
- [x] T1.56 Web Push 발송 (`web-push` + VAPID), 기기별 구독 등록/해제, 410 응답 시 자동 정리
- [x] T1.57 채널 정책: 활성 탭이면 토스트만, 아니면 Push ("항상 둘 다" 옵션)
- [x] T1.58 같은 `tag` 묶기, 카테고리별 rate limit
- [x] T1.59 테스트 알림 버튼
- [x] T1.60 🔍 브라우저/iOS(홈 화면 PWA, 16.4+) 지원 상태 점검과 안내 (R4)
- [x] T1.61 알림 발송을 작업 큐 작업으로 처리

---

## 2단계: files + notes + Samba

**완료 기준**: 웹에서 파일 CRUD/컬럼 뷰/퀵룩이 되고, SMB로 마운트해 같은 파일을 확인한다.

### files 백엔드 (7.1)
- [x] T2.1 🔒 경로 검증 함수 하나로 통합: 정규화, 루트(`/data/files`) 하위 검증, 루트 밖 심볼릭 링크 거부. 테스트 충분히 작성 (`..`, 인코딩, 유니코드 정규화, 심볼릭 링크, 대소문자 등)
- [x] T2.2 목록/메타 API
- [x] T2.3 다운로드 (Range 지원)
- [x] T2.4 업로드 (대용량은 tus 또는 청크, ADR로 선택)
- [x] T2.5 폴더 생성, 이름 변경
- [x] T2.6 복사/이동/삭제/업로드를 백그라운드 작업으로 처리, job ID 반환, SSE 진행률, 취소
- [x] T2.7 휴지통 (삭제 시 이동, 복원, 비우기)
- [x] T2.8 이름 충돌 처리 (덮어쓰기/건너뛰기/이름 변경)
- [x] T2.9 썸네일 (`sharp`, 영상은 ffmpeg), 캐시
- [x] T2.10 압축/압축 해제, 폴더 ZIP 다운로드 (`archiver`). 🔒 압축 해제 시 경로 탈출(zip slip) 방지
- [x] T2.11 chokidar 변경 감지 → 인덱싱 작업 큐 등록 (커넥터는 5단계에서 소비)
- [x] T2.12 즐겨찾기 저장

### files UI
- [x] T2.13 사이드바: 즐겨찾기, 폴더 트리 (`react-complex-tree` 등), 휴지통, 네트워크 드라이브 정보 (SMB 주소 복사)
- [x] T2.14 상단: 브레드크럼 + 주소 직접 입력, 검색, 정렬, 보기 전환
- [x] T2.15 목록 / 아이콘 / 컬럼(Finder 스타일) 보기, 목록 가상화 (`@tanstack/react-virtual`)
- [x] T2.16 다중 선택 (Shift/Ctrl/드래그 박스), 컨텍스트 메뉴 (Radix)
- [x] T2.17 단축키 (`react-hotkeys-hook`): F2, Del, Ctrl+C/V/X, Space 퀵룩
- [x] T2.18 드래그앤드롭 (`dnd-kit`): 폴더 간 이동/복사, OS에서 업로드
- [x] T2.19 창 간 드래그 (메모, 메일 첨부로): 셸 공통 드래그 프로토콜 정의
- [x] T2.20 퀵룩/미리보기: 이미지, PDF (`pdfjs-dist`), 영상/음악, 텍스트/마크다운, 코드
- [x] T2.21 열기 연결: `.md`는 notes, 이미지/영상/PDF는 내장 뷰어
- [x] T2.22 정보 보기(속성) 다이얼로그
- [x] T2.23 작업 진행 패널 (진행률, 취소)

### notes (7.2)
- [x] T2.24 파일 볼륨의 `.md` 읽기/쓰기 (files의 경로 검증 재사용)
- [x] T2.25 CodeMirror 6 에디터, 폴더 트리
- [x] T2.26 unified/remark 파서 + wikilink 플러그인, `[[위키링크]]` 이동
- [x] T2.27 프론트매터 처리
- [x] T2.28 이미지 붙여넣기 (볼트 내 첨부 폴더에 저장)
- [x] T2.29 디바운스 저장 + 충돌 감지 (mtime/etag)
- [x] T2.30 외부(SMB 등) 수정 감지 알림
- [x] T2.31 (2차) 백링크 패널
- [x] T2.32 (2차) 태그
- [x] T2.33 (2차) 그래프 뷰 (d3-force)

### Samba
- [x] T2.34 compose `samba` 서비스 (`445`, 필요 시 `139`), files 볼륨 공유
- [x] T2.35 🔒 SMB 전용 자격증명 관리 (설정에서 설정/변경, 웹 로그인과 분리)
- [x] T2.36 파일 권한/소유자 정합 (gateway와 samba의 UID/GID)
- [x] T2.37 설치 문서에 SMB 인터넷 노출 금지 경고

---

## 3단계: accounts + calendar + contacts

**완료 기준**: Google 일정이 양방향으로 반영되고, `.vcf`/CardDAV 가져오기가 된다.

### accounts (7.3)
- [x] T3.1 `connected_accounts` 테이블, 종류: Google, Microsoft, IMAP/SMTP, CalDAV/CardDAV, Mailgun
- [x] T3.2 🔍 OAuth 클라이언트 ID/Secret 입력 UI와 등록 방법 안내 화면 (R6)
- [x] T3.3 🔒 OAuth 흐름 (PKCE, state 검증), 여러 scope 한 번에 동의
- [x] T3.4 🔒 토큰 암호화 저장, 자동 갱신, `getAccessToken(accountId)` API
- [x] T3.5 만료/재동의 감지 → `account.reauth` 알림 (모듈 ID 규칙에 따라 `accounts.reauth`, ADR 017)
- [x] T3.6 IMAP/SMTP, CalDAV/CardDAV, Mailgun 자격증명 입력과 연결 테스트
- [x] T3.7 HTTPS가 아니면 OAuth 비활성과 안내
- [x] T3.8 계정 설정 변경 시 재인증
- [x] T3.9 Google "테스트" 상태 토큰 만료 대응 문서화 (R6)

### Radicale / DAV
- [x] T3.10 compose `radicale` 서비스 (내부 전용, dav 볼륨)
- [x] T3.11 🔒 Gateway `/dav/*` 프록시
- [x] T3.12 🔒 DAV 전용 앱 비밀번호 발급/폐기 (해시 저장)
- [x] T3.13 DAVx⁵ 연결 안내 문서

### calendar (7.4)
- [x] T3.14 `CalendarProvider` 인터페이스, 내부 일정 JSON 모델 (원본 provider/ID/etag 포함)
- [x] T3.15 `ical.js` + `rrule` 파싱, 반복/예외/타임존 처리와 테스트 케이스 (rrule은 유지보수 중단으로 쓰지 않고 ical.js `Recur`, ADR 019)
- [x] T3.16 로컬 provider (Radicale CalDAV)
- [x] T3.17 Google Calendar provider: syncToken 증분 동기화, 쓰기 반영
- [x] T3.18 일반 CalDAV provider (`tsdav`)
- [x] T3.19 ICS 구독 provider (URL 폴링, 읽기 전용)
- [x] T3.20 (선택) Microsoft Graph provider (Q2 답변으로 3단계에 포함, calendarView delta, ADR 022)
- [x] T3.21 동기화 작업 스케줄 (작업 큐)
- [x] T3.22 UI: FullCalendar 또는 Schedule-X (ADR로 선택), 일정 생성/수정/삭제
- [x] T3.23 캘린더별 표시/색상, 새 일정 기본 저장 캘린더 설정
- [x] T3.24 리마인더: 작업 큐 스케줄로 `calendar.reminder` 알림 (토스트 + Push)

### contacts (7.5)
- [x] T3.25 Radicale CardDAV 원본, vCard ↔ 내부 JSON 변환
- [x] T3.26 전화번호 정규화 (`libphonenumber-js`)
- [x] T3.27 연락처 목록/상세/편집 UI
- [x] T3.28 가져오기: `.vcf` 파일
- [x] T3.29 가져오기: CSV (구글 연락처 형식 포함)
- [x] T3.30 가져오기: DAVx⁵ 등 CardDAV 양방향 (`/dav` + 앱 비밀번호)
- [x] T3.31 가져오기: Google People API
- [x] T3.32 중복 감지 (이름/전화/이메일)와 병합 미리보기 UI
- [x] T3.33 다른 모듈용 연락처 조회 API (메일 자동완성, 참석자, 스포트라이트 `@`, 에이전트 도구)
- [x] (8단계) KDE Connect 연락처 가져오기 → T8.11

---

## 4단계: mail

**완료 기준**: 외부 계정 2개 이상을 통합 받은편지함으로 보고, Gmail 별칭(Mailgun) 발송을 검증한다.
**선행**: Q3, Q4, R8, R9

### (a) 계정 1개 읽기 전용
- [x] T4.1 🔍 ADR: mbsync(Maildir) vs ImapFlow(IDLE, DB 저장) 결정 (R8) → ImapFlow, ADR 023
- [x] T4.2 `mail_*` 테이블 (계정/폴더/메시지 메타), 모든 행에 `account_id`
- [x] T4.3 동기화 작업 구현 (결정된 방식), mail 볼륨 (모듈 SDK v4 `ctx.db`, IDLE + 5분 cron)
- [x] T4.4 `mailparser` 파싱, 첨부 저장
- [x] T4.5 🔒 HTML 정화 (DOMPurify) + 원격 이미지 기본 차단 + sandboxed iframe 렌더링 (테스트)
- [x] T4.6 메일 UI: 폴더 목록, 메시지 목록(가상화), 읽기 화면, 원격 이미지 허용 토글

### (b) OAuth2
- [x] T4.7 🔒 XOAUTH2 인증 (accounts의 `getAccessToken`), 앱 비밀번호 인증

### (c) 발송, 상태 변경, 다계정
- [x] T4.8 `MailSender` 인터페이스, 발송 결과/오류를 감사 로그와 알림에 기록
- [x] T4.9 Tiptap 작성 에디터, 초안 자동 저장
- [x] T4.10 답장/전달/첨부 (files에서 드래그 포함), 연락처 자동완성
- [x] T4.11 상태 변경(읽음/별표/이동/삭제) 원본 서버 반영 (Q4)
- [x] T4.12 다계정, 통합 받은편지함과 계정별 보기
- [x] T4.13 `mail.new` 알림
- [x] T4.14 🔒 외부 식별자(메일 ID, 폴더명) 정규화/검증

### (d) 별칭/Mailgun Identity
- [x] T4.15 `SendIdentity` 모델과 관리 UI (주소, 표시 이름, 서명, 수신 계정, `sendVia`)
- [x] T4.16 🔍 방식 A: Gmail 별칭 경유 발송, `sendAs.list` 조회 (R9: 목 Gmail로 검증, 테스트 계정 최종 확인은 `docs/mail.md` 절차, ADR 025)
- [x] T4.17 방식 B: SMTP(Mailgun) 직접 발송
- [x] T4.18 방식 C: Mailgun API 발송
- [x] T4.19 B/C 발송 후 IMAP APPEND로 보낸편지함 사본 저장 (옵션: BCC)
- [x] T4.20 From 드롭다운 (전 계정 Identity), 답장 시 수신 주소와 일치하는 Identity 자동 선택

---

## 5단계: search + 스포트라이트

**완료 기준**: 한국어 검색 품질 확인 ADR, `@`, `=`, 통합 결과 스트리밍이 동작한다.
**선행**: R10 (엔진은 Meilisearch로 확정, ADR 002)

### search (7.7)
- [x] T5.1 compose `meilisearch` 서비스 (내부 전용, `meili-data` 볼륨), 마스터 키 자동 생성과 암호화 저장, `search_docs`(인덱싱 상태 추적) 테이블
- [x] T5.2 `IndexDoc` 스키마, `SearchEngine` 인터페이스 (`index`, `delete`, `search`)
- [x] T5.3 🔍 Meilisearch 엔진 구현 (R10, ADR 026): 인덱스 설정(검색 필드 가중치 제목 > 본문, 최신성 정렬, 필터 가능 필드)
- [x] T5.4 짧은(1~2글자) 한국어 검색어 동작 확인과 보완
- [x] T5.5 (대비책, 필요 시에만) 한국어 품질 부족 시 bigram 토큰 → Postgres `tsvector`(simple) 엔진. 기본은 구현하지 않음 → 품질 확인 결과 불필요 (ADR 026)
- [x] T5.6 인덱서 워커: 멱등 처리, 전체 재인덱싱 명령 (인덱스 손상/불일치 복구 수단)
- [x] T5.7 커넥터: files, notes, mail, calendar, contacts
- [x] T5.8 긴 문서 청크 분할 (`chunks` 인덱스, RAG 컨텍스트용)
- [x] T5.9 한글 초성 검색 유틸 (서버/클라이언트 공용)
- [x] T5.10 매니페스트 `searchSources` 기반 소스 등록 (모듈 SDK v5 `connector`, ADR 027)
- [x] T5.11 Meilisearch 헬스 체크를 `/api/health`와 monitor에 연결 (monitor는 7단계가 `/api/modules/health`의 `search`를 읽는다)
- [x] T5.12 실제 데이터로 한국어 검색 품질 확인 → ADR 기록 (ADR 026, 테스트 데이터/E2E 스택 기준)

### 스포트라이트 (7.8)
- [x] T5.13 단축키 (`Ctrl+K` / `Alt+Space`, 설정에서 변경)
- [x] T5.14 즉시 층: 앱/설정 항목/액션 uFuzzy 매칭 (+ 초성)
- [x] T5.15 서버 층: `GET /api/search/stream?q=` SSE, 소스별 `results`/`done` 이벤트, 디바운스, `AbortController` 취소
- [x] T5.16 `>` 액션 (매니페스트 `actions`)
- [x] T5.17 `=` 계산 (mathjs)
- [x] T5.18 `@` 연락처
- [x] T5.19 🔍 자연어 일정 (`chrono-node` + 한국어 자체 파서, R11, ADR 028)
- [x] T5.20 `!` 터미널 한 줄 (확인 필수, 7단계 터미널과 연결) → 접두사/확인 창/`terminal` 앱 연결 지점까지, 실행은 T7.7
- [x] T5.21 `?` 에이전트 질문 (6단계 에이전트와 연결) → 접두사/`agent` 앱 연결 지점까지, 실행은 T6.28
- [x] T5.22 결과 미리보기 패널, 최근/빈도 가중치

---

## 6단계: llm 코어 + agent + 승인 흐름

**완료 기준**: provider 연결/비용 대시보드, 완료/승인 알림 수신, 승인 없이 쓰기/외부 도구 실행 불가.
메일 초안 → 승인 + 재인증 발송, Office/PDF 읽기·생성·수정(docrunner), 스킬 로드, 원격 MCP 도구 호출(승인), 메모리 recall/자동 저장이 동작한다.
**선행**: R12, R13, R16(완료), R17(원격 부분), R18, R19, R20

### packages/llm (7.9)
- [x] T6.1 🔍 provider 레지스트리 구조: `providerId → { package, factory, 설정 스키마, 모델 목록 방식 }` (R12)
- [x] T6.2 공식/커뮤니티 provider 등록 (추가는 의존성 + 레지스트리 항목만으로 끝나게)
- [x] T6.3 OpenAI 호환 provider (`@ai-sdk/openai-compatible`): baseURL, API 키, 커스텀 헤더, 모델 ID
- [x] T6.4 `getModel(purpose)` 팩토리, `wrapLanguageModel` 사용량 미들웨어 항상 적용
- [x] T6.5 `llm_providers`, `llm_models`, `model_prices`, `llm_usage` 테이블
- [x] T6.6 usage 기록: 입력/출력/캐시/추론 토큰, 비용, 단가 스냅샷, 용도, run ID. 스트리밍 중단/실패 부분 사용량 포함
- [x] T6.7 단가 없는 모델은 비용 null ("단가 미설정"), 0으로 가정하지 않음
- [x] T6.8 🔍 알려진 모델 단가 초기값 (R13)
- [x] T6.9 예산: 월 한도, 80%/100% `llm.budget` 알림, 100% 자동 차단 옵션

### modules/llm-settings
- [x] T6.10 provider 추가/삭제, 키 입력(암호화), 연결 테스트
- [x] T6.11 모델 등록 (수동 / 목록 조회), 단가 편집
- [x] T6.12 용도별 기본 모델 지정 (에이전트, 빠른 작업, 요약 등)
- [x] T6.13 비용 대시보드: 일/주/월, 모델별, 용도별, run별 합계와 추이
- [x] T6.14 설치 마법사 선택 단계에 LLM provider 연결 연결

### agent (7.10)
- [x] T6.15 `agent_runs`, `agent_approvals` 테이블
- [x] T6.16 AI SDK tool-calling 루프를 워커 작업으로 실행 (브라우저를 닫아도 지속)
- [x] T6.17 SSE 스트리밍, 중지/재개
- [x] T6.18 매니페스트 `agentTools` → AI SDK `tool()` 자동 등록 (zod 입력)
- [x] T6.19 모듈별 도구: `search`, `read_mail`, `list_events`, `create_note`, 연락처 조회 등
- [x] T6.20 🔒 위험도 등급 집행: `read` 즉시 / `write` 미리보기 + 승인 / `destructive`·`external` 승인 + 패스키 재인증
- [x] T6.21 🔒 승인 시 실행 일시정지, `agent.approval` 알림(토스트 + Push, 승인/거부 액션). `external`은 앱에서 재인증 후 처리
- [x] T6.22 🔒 프롬프트 인젝션 방어: 도구 결과 `<untrusted_content>` 래핑, 시스템 프롬프트 지시, 외부 콘텐츠를 읽은 뒤의 `external` 호출은 항상 승인
- [x] T6.23 최대 스텝 수, 실행 시간, 토큰 예산 제한
- [x] T6.24 모든 도구 호출 감사 로그
- [x] T6.25 키워드 RAG: 검색 도구 반복 호출, 답변에 출처 딥링크 표시
- [x] T6.26 `agent.completed` 알림
- [x] T6.27 에이전트 UI: 대화, 실행 기록, 도구 호출 표시, 승인 카드
- [x] T6.28 스포트라이트 `?` 연결, 기존 LLM 기능(요약, 일정 파싱) `getModel` 경유
- [x] T6.65 🔒 10분 자동 승인 (ADR 063): 채팅 화면 버튼, 켤 때 확인 창 + 본인 확인, 그 대화의 모든 승인 요청(대기 중 포함)을 자동 승인, 자동화 run과 사용자 입력이 필요한 도구 제외, 감사 로그

### agent 쓰기 도구, 문서 생성 (ADR 029, 033)
- [x] T6.29 모듈 SDK v6: `AgentToolDef.preview`/`untrusted`, `ServerModule.agentSkills` (ADR 029, 매니페스트 변경)
- [x] T6.30 🔒 mail 도구: `get_mail`(read, untrusted), `draft_mail`(write: 새 메일/답장/전달, 첨부는 files 경로 검증), `send_mail`(external: `draftId`만, 승인 + 재인증, 승인 시점 초안 해시 비교)
- [x] T6.31 notes 도구: `read_note`(read, untrusted), `create_note`, `update_note`(write, diff 미리보기, etag 충돌 시 실패)
- [x] T6.32 🔒 files 도구: `list_files`, `read_file`(read, 텍스트, 크기 제한, untrusted). 경로 검증에 에이전트 쓰기 금지 접두사(`/.agent/` 등) 추가와 테스트
- [x] T6.33 calendar 도구: `create_event`, `update_event`(write), `delete_event`(destructive)
- [x] T6.34 ~~`packages/docgen`(TS docx/pdfmake)~~ → ADR 033으로 대체. mdast → `docx_create`/`pdf_create` JSON 스펙 변환기(gateway), 원격 이미지/raw HTML 거부, 크기 제한
- [x] T6.35 `create_document` 도구(write, 덮어쓰기는 destructive, 작업 큐, docrunner 경유), notes 앱 "내보내기(DOCX/PDF)" 메뉴
- [x] T6.62 🔒 files 텍스트 편집 도구 (ADR 062): `read_file`에 etag 추가, `write_file`(새 파일, 덮어쓰기는 overwrite + etag), `edit_file`(etag + 부분 교체). 텍스트·UTF-8만, diff 미리보기, 직전 스냅샷 실패 시 쓰지 않음
- [x] T6.63 🔒 files `create_folder`, `move_file`(write, 대상이 있으면 실패, 버전 히스토리 이동). 원본·대상 모두 보호 폴더와 AI 금지 폴더 검사
- [x] T6.64 🔒 files `delete_file`(destructive, 휴지통으로만, 최대 50개, 미리보기에 크기·파일 수)

### docrunner: Hermes Office/PDF 스크립트 (ADR 033)
- [x] T6.56 🔍 Hermes `microsoft-office`/`pdf` 벤더링: 특정 커밋 복사, `LICENSE`, `UPSTREAM.md`(커밋/로컬 수정 목록), 갱신 스크립트. OCR 스크립트 제외 (R20)
- [x] T6.57 🔍 `services/docrunner` 이미지: Python 3.12 slim(고정), Hermes 고정 의존성(해시 포함), LibreOffice headless, Pretendard TTF + Noto CJK, 비root/읽기 전용 루트/`cap_drop`. reportlab 한글 글꼴 패치 (R18)
- [x] T6.58 🔒 실행기 API: 내부 토큰, 허용 목록 도구만, `shell=False`, 경로 재검증(`/data/files` 하위, 심볼릭 링크 거부), 호출별 임시 디렉터리, 시간/출력 제한, LibreOffice 매크로 비활성 + 호출별 프로필
- [x] T6.59 compose `docrunner`: `docs` 네트워크(`internal: true`, gateway만), files 볼륨 읽기 전용, `docrunner-scratch` 공유 볼륨, 메모리/CPU/pids 제한, health
- [x] T6.60 🔒 gateway 문서 도구 등록(ADR 033 표): zod 입력, read 결과 untrusted, 새 파일은 write, 원본 교체는 destructive(원본 휴지통), scratch → files 반영(이름 충돌, 인덱싱, 감사 로그), `pdf_secure` 비밀번호는 승인 카드에서 입력
- [x] T6.61 번들 스킬 `microsoft-office`, `pdf`: 원문 절차/references 유지, 실행 부분을 타입 도구 사용법으로 교체, OCR 절 제거. CI에서 Hermes 테스트 + 자체 테스트(한글 PDF 왕복, 경로 탈출, 허용 목록 밖 거부, 매크로 미실행)

### 스킬 (ADR 030)
- [x] T6.36 SKILL.md 로더: zod 프론트매터(사양 밖 필드는 `extra`), 이름/디렉터리 일치, 크기 제한, 소스 우선순위(사용자 > 모듈 > 번들), 변경 감지
- [x] T6.37 🔒 시스템 프롬프트 스킬 목록, `load_skill`/`read_skill_file`(read, 스킬 디렉터리 밖·심볼릭 링크 거부), `/<skill-name>` 지정, `allowed-tools` 무시
- [x] T6.38 🔒 스킬 관리 UI: 목록/켜기·끄기/보기/가려진 스킬 표시, zip·폴더 가져오기(zip slip 방지, 기본 off), 감사 로그
- [x] T6.39 번들 스킬: Hermes 이식 5개(도구 이름 맞춤, `license`/`author` 유지, `metadata.source`, `THIRD_PARTY.md`) + 자체 `mail-writing`, `document-writing`
- [x] T6.40 🔒 에이전트 쓰기 도구로 스킬 디렉터리를 만들거나 고칠 수 없음을 테스트 (지속형 인젝션 방지)

### MCP 클라이언트 (ADR 031)
- [x] T6.41 `mcp_servers` 테이블, `@desk/llm/mcp`(`@ai-sdk/mcp`) 래퍼, 서버별 연결 풀/유휴 종료, `health()` 반영
- [x] T6.42 🔒 원격 서버(Streamable HTTP/SSE) 등록 UI: URL zod 검증(https, 사설망 http 예외, 내부 호스트명 거부), 헤더 시크릿 암호화, 리디렉트 거부, 재인증, 오류에서 URL 쿼리/응답 본문 제거
- [x] T6.43 🔒 MCP 도구 등록: `mcp__<slug>__<tool>`, 기본 `external`, 결과 untrusted, 도구 목록 해시 고정 → 바뀌면 비활성 + `agent.mcp_changed` 알림 + 재승인
- [x] T6.44 도구별 켜기/끄기, 위험도 조정(재인증, 감사 로그), 호출 시간/결과 크기/run당 호출 수 제한
- [ ] T6.45 (선택) 🔍 원격 MCP OAuth (`authProvider`, 인가 서버 허용 목록, HTTPS에서만)

### 장기 메모리: Hindsight (ADR 032)
- [x] T6.46 🔍 R19 조사 마무리 → ADR 032 확정(필요 시 대체 ADR). 막히면 멈추고 사용자에게 묻는다
- [x] T6.47 compose `hindsight`(버전 고정, UI 포트 미공개), `hindsight-postgres`(pgvector), `memory` 네트워크(gateway만), `hindsight-pg`/`hindsight-models` 볼륨, 끄기용 프로필
- [x] T6.48 🔒 gateway 내부 LLM 프록시 `/internal/llm/v1/chat/completions`: memory 네트워크 전용 리스너, 내부 토큰(자동 생성, 암호화, 상수 시간 비교), zod 검증, `getModel("memory")`, usage `memory` 기록, 예산 차단 시 429
- [x] T6.49 `packages/memory`: REST 클라이언트(응답 zod 검증), bank `owner` 초기화, Memory Defense `redact` 강제
- [x] T6.50 🔒 run 시작 recall: 토큰 예산 내 `<memory>` 블록(참고 데이터, 지시 아님), 오염된 기억이 있으면 run을 "외부 콘텐츠를 읽음"으로 표시
- [x] T6.51 run 끝 자동 retain(작업 큐): 사용자 발화/최종 답변/도구 호출 요약, 도구 결과 원문 기본 제외, `run_id`/`source`/`tainted` 메타데이터, 실패 시 재시도
- [x] T6.52 메모리 도구: `recall_memory`, `reflect_memory`(read), `remember`(즉시, 감사 로그). 🔒 에이전트의 삭제/수정 경로 없음 테스트
- [x] T6.53 메모리 UI(agent 앱 "메모리" 탭): 목록/검색/출처 run 링크/`tainted` 표시/삭제/일괄·전체 삭제(재인증)/내보내기
- [x] T6.54 메모리 설정: 켜기/끄기, 자동 저장 일시정지, 도구 결과 저장 여부, 저장 제외 모듈, recall 토큰 예산. llm-settings에 `memory` 용도 모델
- [x] T6.55 한국어 retain/recall 품질 확인 → ADR 기록 (ADR 026 방식), Hindsight/모델 준비 상태 `health()`

---

## 7단계: terminal + monitor

**완료 기준**: 재인증 후 터미널을 열고, 컨테이너 상태를 확인한다.

### terminal (7.12)
- [x] T7.1 `services/terminal` 이미지: Node + `node-pty` WS 서버, git/node/일반 CLI 도구
- [x] T7.2 홈 디렉터리 볼륨 영속화 (`terminal-home`), 파일 볼륨 선택 마운트
- [x] T7.3 🔒 Gateway WS 프록시 (`@hono/node-ws`), 세션 시작 시 재인증, 내부 토큰으로 terminal 서비스 인증
- [x] T7.4 세션 기록(감사 로그), 유휴 타임아웃, 동시 세션 수 제한
- [x] T7.5 `xterm.js` 프론트 (리사이즈, 복사/붙여넣기)
- [x] T7.6 호스트 셸 직접 접근 기본 비활성 확인
- [x] T7.7 스포트라이트 `!` 실행 연결, 에이전트 터미널 도구(`destructive`)

### monitor (7.14)
- [x] T7.8 compose `docker-proxy` (읽기 전용 docker-socket-proxy)
- [x] T7.9 `dockerode`로 컨테이너 상태, CPU/메모리, 로그 tail (dockerode 대신 fetch + zod Engine API 클라이언트, ADR 039)
- [x] T7.10 🔍 호스트 지표 (R14), 디스크 사용량
- [x] T7.11 LLM 비용 요약 위젯, 백업 상태 위젯 (백업 값은 14단계 T14.6에서 연결(구 T9.5), 지금은 "미구성")
- [x] T7.12 매니페스트 `health()` 결과 표시

### stdio MCP, 스킬 스크립트 (ADR 030, 031)
- [x] T7.13 🔒🔍 MCP stdio 브리지: terminal 컨테이너 내부 WS, 내부 토큰, 등록된 서버 ID의 명령만 실행, 환경변수 시크릿 실행 시 주입, 프로세스 수/메모리/유휴 제한. gateway 사용자 정의 `MCPTransport` (R17)
- [x] T7.14 🔒 스킬 `scripts/` 실행: 에이전트 터미널 도구(destructive, 승인 + 재인증) 경유만

---

## 8단계: kdeconnect

**완료 기준**: 폰 알림/파일 전송/연락처 가져오기가 동작한다.
**선행**: R15, R7 조사 ADR

- [x] T8.1 🔍 ADR: 헤드리스 구동, D-Bus 인터페이스, 연락처 플러그인 접근 (R15, R7)
- [x] T8.2 compose `tailscale` 사이드카 (`TS_USERSPACE=false`, `/dev/net/tun`, `NET_ADMIN`, `ts-state` 볼륨, internal 네트워크 연결) (internal 대신 gateway + tailscale만 있는 `phone` 네트워크, 프로필 `phone`, ADR 040)
- [x] T8.3 `services/kdeconnect` 이미지: `dbus-run-session`으로 kdeconnectd 구동, `network_mode: service:tailscale` (플러그인 허용 목록 6개만 이미지에 남김)
- [x] T8.4 D-Bus ↔ JSON/WebSocket 브리지 (`dbus-next`), 내부 인증 (`dbus-next` 대신 유지보수 중인 `@homebridge/dbus-native`, tailnet 쪽 연결 차단, ADR 040)
- [x] T8.5 페어링 정보/인증서 영속화 (`kdeconnect-state`)
- [x] T8.6 폰 tailnet IP 등록 UI, 페어링 흐름
- [x] T8.7 기기 상태/배터리, 핑
- [x] T8.8 폰 알림 보기 → 알림 센터 미러링 (`kdeconnect.phone`)
- [x] T8.9 파일 보내기/받기 (files 연동), 에이전트 도구 `send_phone_file`
- [x] T8.10 클립보드 동기화
- [x] T8.11 연락처 가져오기 (일회성 + 수동 재동기화), contacts 중복 병합 흐름 재사용
- [ ] T8.12 (후순위) 문자, 원격 입력 (문자 완료: 대화 읽기/보내기, 에이전트 `send_sms`, ADR 041. 원격 입력은 후속)

---

## 9단계: 다듬기

**완료 기준**: PWA로 설치되고 핵심 흐름 E2E가 통과한다. (v7: 백업과 배포는 14단계로 이동)

- [x] T9.1 PWA: manifest, Service Worker 앱 셸 캐시, 설치 안내 (13단계 공유 타깃의 선행) (ADR 042: 새 의존성 없이 sw.js + 빌드 때 셸 목록 주입, 업데이트는 안내 후 적용, 오프라인 화면)
- [x] T9.2 성능: 번들 분석, 코드 분할 점검, 목록 가상화 점검, 쿼리 인덱스 점검 (ADR 042: 첫 화면 JS gzip 261→136 kB + CI 예산, br/gz 미리 압축, 메모/연락처/열 보기/휴지통 가상화, 인덱스 마이그레이션 0006)
- [ ] T9.3 (14단계) compose `backup` 서비스 → T14.1~T14.4로 확장
- [x] T9.4 (14단계) 복구 테스트 절차 문서와 실제 복구 테스트 → T14.16
- [ ] T9.5 (14단계) 백업 상태를 monitor 위젯에 연결 → T14.6
- [x] T9.6 Playwright 핵심 흐름: 마법사, 로그인, 창 열기, 파일 업로드, 에이전트 승인 (e2e/core/core.spec.ts, pnpm test:e2e:core, PWA 설치/오프라인 포함)
- [x] T9.7 (14단계) 배포: GHCR 이미지 게시, 최종 `compose.yaml`/`.env.example`, 설치 문서 → T14.17
- [ ] T9.8 (선택) MCP 서버 엔드포인트: 토큰 인증, 동일한 위험도 승인 정책 (9단계에서는 하지 않음. 13단계 pi_tokens(T13.12) 이후 후속)

---

## 10단계: tasks + AI 액션

**완료 기준**: 할 일의 오늘/예정/전체/칸반 보기, 반복, 마감 알림이 동작한다. 메일에서 할 일을 추출해 적용하고, 같은 입력은 캐시에서 나오며, AI 금지 폴더는 거부된다.
**선행**: Q5, R21

### tasks (7.16)
- [x] T10.1 🔍 ADR: 할 일 저장소 (Postgres 원본 vs Radicale VTODO, R21, Q5) (ADR 043: Postgres 원본, 폰 동기화 없음)
- [x] T10.2 `tasks`, `task_projects`, `task_links` 테이블과 마이그레이션 (상태, 마감/시작일/시간대, 우선순위, 태그, 부모 ID, 정렬 순서, RRULE) (0007, `@desk/db/tasks`)
- [x] T10.3 할 일 CRUD API (zod), 하위 작업 깊이 제한, 순서 변경 (깊이 3, 순환 금지, 실수 position)
- [x] T10.4 반복: ical.js `Recur`로 다음 회차 계산, 완료 시 다음 회차 생성, 완료일/마감일 기준. 시간대/DST 테스트
- [x] T10.5 🔒 링크: 메일/노트/일정/파일 식별자를 각 모듈 검증 함수로 확인, 끊긴 링크 표시, 각 모듈 화면에 연결된 할 일 표시 (모듈 SDK v7 항목 제공자, ADR 044. 메일/메모 화면에 표시)
- [x] T10.6 할 일 앱 UI: 오늘/예정/전체 보기, 필터(프로젝트/태그/우선순위/상태), 상세 편집, 하위 작업
- [x] T10.7 칸반 보드 (`dnd-kit`, 상태 열, 드래그로 상태/순서 변경)
- [x] T10.8 빠른 추가: 자연어 마감(ADR 028 파서), `#태그`, `+프로젝트`, `!우선순위`. 스포트라이트 `>` 액션 (`> 할 일 …`, 반복 "매주 금요일"/"평일"도. 파서는 `@desk/shared/nl-date`로 옮김)
- [x] T10.9 calendar 마감 레이어 (켜기/끄기, 클릭 시 할 일 열기, 드래그로 마감 변경)
- [x] T10.10 `tasks.due` 알림 (pg-boss 스케줄, 미리 알림 설정, 알림 액션 "완료"/"내일로 미루기"), 마감 변경 시 재예약 (startAfter 작업 + 5분 보조 확인, `ctx.onNotificationAction`)
- [x] T10.11 mail 읽기 화면 "할 일로 만들기" (링크 포함)
- [x] T10.12 에이전트 도구: `list_tasks`, `get_task`(read) / `create_task`, `update_task`, `complete_task`(write, 미리보기) / `delete_task`(destructive)
- [x] T10.13 검색 커넥터 `task` (`IndexDoc.source`에 추가)

### AI 액션 (7.17)
- [x] T10.14 `modules/ai-actions` 골격, 액션 레지스트리 (요약, 번역, 답장 초안, 분류, 할 일/일정 추출, 교정), 액션별 `getModel` 용도와 프롬프트 버전 (실행기는 gateway 코어, ADR 045)
- [x] T10.15 🔒 `POST /api/ai-actions/run`: 서버가 대상 내용을 직접 읽음(메일은 정화 텍스트), `<untrusted_content>` 래핑, 도구 없음, SSE 스트리밍, usage 용도 `ai_action:<id>`, 예산 차단
- [x] T10.16 구조화 결과(추출, 분류) zod 검증, 실패 시 재시도/오류 표시
- [x] T10.17 `ai_action_cache`: 키 = 액션/옵션/모델/프롬프트 버전/입력 해시, TTL, "다시 생성", 전체 비우기, 대상 삭제 시 같이 삭제
- [x] T10.18 🔒 `ai_policies` AI 금지 폴더(메일 폴더, 노트/파일 폴더, 상속)와 `aiPolicy.check()` 한 함수. AI 액션, 에이전트 읽기 도구, 검색 RAG 청크, 메모리 자동 저장에 적용하고 테스트 (자동화는 T12.11에서 같은 함수 사용)
- [x] T10.19 mail UI: AI 액션 메뉴, 결과 패널, 적용(답장 초안 → 작성 창, 분류 → 라벨/이동, 추출 → 항목 선택 후 할 일/일정 생성) (메일에 라벨이 없어 분류는 폴더 이동)
- [x] T10.20 notes UI: AI 액션 메뉴, 교정/번역 diff 적용(etag 충돌 시 실패), 추출 적용 (분류는 태그 덧붙이기)
- [x] T10.21 🔒 적용 전에는 저장/발송이 없음을 테스트 (run API가 어떤 쓰기도 하지 않음)
- [x] T10.22 AI 금지 폴더 설정 UI (메일 폴더 메뉴, 파일/노트 폴더 메뉴, 설정 앱 목록)

---

## 11단계: 버전 히스토리 + 공유 링크

**완료 기준**: SMB에서 바꾼 파일과 에이전트가 쓰기 전 내용을 복원하고, 노트 diff를 본다. 공유 링크의 만료/횟수 제한/비밀번호/폐기가 동작한다.
**선행**: Q7, R22

### 버전 히스토리 (7.18)
- [x] T11.1 🔍 ADR: 버전 저장소 방식 (전체 해시 vs 청크 중복 제거, 압축, diff 라이브러리, R22) (ADR 046: 파일 단위 SHA-256, zstd, 자체 diff. 모듈 SDK v8 `ctx.versions`는 ADR 047)
- [x] T11.2 compose `versions-data` 볼륨, `file_versions`/`version_blobs` 테이블, 내용 주소 blob 저장/읽기 (원자적 쓰기, 해시 검증) (0008, gateway `src/versions/`, `VERSIONS_DIR`)
- [x] T11.3 🔒 버전 저장소는 files 경로 검증/SMB/에이전트 도구로 접근 불가 (테스트) (파일 볼륨 안이면 시작 거부, compose는 gateway만 마운트)
- [x] T11.4 저장 시점 훅: 웹 저장(노트 묶음 간격), 업로드/충돌 덮어쓰기, 복원
- [x] T11.5 🔒 에이전트/자동화/docrunner 결과 반영 직전 스냅샷 (출처 `agent`/`automation`), 원본 교체 포함 테스트
- [x] T11.6 외부(SMB) 변경: chokidar 이벤트 디바운스 후 저장, 노트 볼트와 지정 폴더의 기준 버전 생성 작업 (경로별 5초 디바운스, 기준 버전 작업 `versions.baseline`)
- [x] T11.7 대상/제외 설정: 크기 상한, 제외 확장자/폴더, 폴더별 끄기 (설정 앱 "파일 기록·공유", 파일 앱 폴더 메뉴 "버전 기록 끄기")
- [x] T11.8 gateway 이동/이름 변경 시 히스토리 이동, "삭제된 파일의 버전" 조회 (SMB 이동은 삭제 + 생성, 파일 앱 사이드바 "삭제된 파일의 버전")
- [x] T11.9 파일 정보 보기 "버전" 탭: 목록(날짜별 묶음), 미리보기, 다운로드, 복원(etag 검사), 사본으로 복원
- [x] T11.10 notes 버전 패널: inline/side-by-side diff, 복원
- [x] T11.11 보존 정책(시간/일/주 단위 솎아내기, 전체 용량 상한) 정리 작업, 참조 없는 blob GC, 저장소 비우기(재인증)
- [x] T11.12 버전 저장소 사용량을 monitor에 표시

### 공유 링크 (7.19)
- [x] T11.13 `share_links`, `share_access_log` 테이블. 기능 켜기 설정(기본 꺼짐, 재인증) (ADR 048, 설정 `share` 저장은 재인증)
- [x] T11.14 🔒 생성 API: 세션 + 최근 재인증 필수, API 토큰/에이전트/자동화 경로 없음(테스트), 토큰 32바이트+ 무작위·해시 저장·1회 표시, 만료 필수(상한), 횟수 제한, 비밀번호 argon2id
- [x] T11.15 🔒 공개 경로 `/s/:token`: 인증 미들웨어 예외는 이 경로만, 최소 공개 페이지(셸 미포함), 상수 시간 비교, 만료/횟수/폐기를 같은 응답으로 거부
- [x] T11.16 🔒 다운로드: `attachment` + `nosniff` + `CSP: sandbox`, Range, 매 요청 경로 재검증, 루트 밖 심볼릭 링크/보호 경로 제외, 폴더 목록과 ZIP 스트리밍
- [x] T11.17 🔒 비밀번호 실패 토큰+IP 지수 백오프, 경로별 rate limit
- [x] T11.18 공유 경로 전용 IP allowlist (기본은 메인과 같음, 넓힐 때 경고) (Q7: 기본 `0.0.0.0/0`, `::/0`. 메인 allowlist는 `/s/*`에 적용하지 않는다)
- [x] T11.19 파일 앱: "공유 링크 만들기" 다이얼로그, 링크 목록(접근 기록, 남은 횟수, 즉시 폐기), `share.accessed` 알림(선택)
- [x] T11.20 만료 링크와 오래된 접근 기록 정리 작업, 생성/폐기/설정 변경 감사 로그

---

## 12단계: 자동화 + 대시보드 위젯

**완료 기준**: "매일 아침 8시 브리핑" 규칙이 돌고, "메일이 오면 일정 등록 제안"이 승인 알림으로 오며, 드라이런으로 미리 확인한다. 허용 목록 밖의 쓰기와 `destructive`/`external` 동작은 자동 실행되지 않는다. 대시보드 위젯 배치가 기기별로 저장된다.
**선행**: R23, R24

### 모듈 SDK v9
- [x] T12.1 ADR: 모듈 SDK v9 (`widgets`, `automation.triggers`/`actions`, 매니페스트 변경) (10단계에서 v7, 11단계에서 v8을 썼다, ADR 044, 047) (ADR 049: 위젯은 매니페스트 + 웹 모듈 lazy 컴포넌트, 트리거/동작은 `ServerModule.automation`, 동작은 같은 모듈 에이전트 도구)
- [x] T12.2 `WidgetDef`, `AutomationTriggerDef`, `AutomationActionDef` 타입과 로더 등록, `GET /api/modules` 직렬화 (`GET /api/modules`에 `widgets`, 레지스트리 `automationDefs()`, `ctx.automation.emit`)

### automation (7.20)
- [x] T12.3 🔍 `automation_rules`, `automation_runs` 테이블, 규칙 zod 스키마 (트리거, 조건, 동작 목록, 허용 목록, 제한) (0009, `@desk/shared` `ruleInputSchema`, 저장 때 카탈로그 검증)
- [x] T12.4 트리거: 스케줄(cron/간단 편집기, 시간대, pg-boss, R23), 새 메일(계정/폴더/보낸 사람/키워드), 파일 변경(경로 검증, 디바운스) (`automation.tick` 큐에 규칙 ID key, 소유자 시간대 기본. `mail.new`, `files.changed`(글롭 + 경로별 디바운스))
- [x] T12.5 🔒 웹훅 트리거 `/api/hooks/:ruleId`: 규칙별 시크릿(해시 저장, 상수 시간 비교) 또는 HMAC 서명, 본문 크기 제한, rate limit, 본문 untrusted (secret 해시/HMAC 암호화 저장, 실패는 같은 404, 64KB, IP·규칙당 분당 60회 + 실패 백오프)
- [x] T12.6 모듈 트리거 추가: 일정 시작 전, 할 일 마감, 폰 이벤트(배터리, 알림) (`calendar.before_start`, `tasks.due`, `kdeconnect.battery_low`/`kdeconnect.notification`)
- [x] T12.7 동작: 에이전트 실행(도구 범위 지정), 알림, 노트 생성/덧붙이기, 할 일/일정 생성, AI 액션, 메일 초안. 템플릿 변수(zod 검증, 없는 변수는 오류) (코어 알림/AI 액션/에이전트 + 도구 동작, 새 `append_note`. `{{a ?? b}}`, 단계 `when`)
- [x] T12.8 🔒 무인 실행 정책: `read`/알림 즉시, `write`는 허용 목록만 자동 실행·나머지는 "제안"(`automation.approval`), `destructive`/`external`은 허용 목록 불가·항상 승인 + 재인증. 규칙 안의 에이전트 실행에도 같은 집행. 승인 대기 만료 (`decideMode` 한 곳, 승인 해시 고정, 에이전트는 `tool_scope`/`auto_allow`, 기본 24시간 만료)
- [x] T12.9 🔒 허용 목록 변경 재인증 + 감사 로그, 정책 우회 경로 없음 테스트 (규칙 JSON 직접 저장 포함) (`automation.allowlist` 감사 로그, DB 직접 저장도 실행 때 다시 판단)
- [x] T12.10 🔒 안전장치: 규칙별 rate limit/동시 실행 1개, 시간/스텝/비용 상한(규칙별 월 예산), 자동화 출처 표시로 자기 트리거 방지, 연쇄 깊이 제한, 연속 실패 시 자동 끄기 + `automation.failed`, 전체 일시정지 (규칙 행 잠금, AsyncLocalStorage 출처 + 최근 쓴 경로, 기본 깊이 2, 연속 3회 실패)
- [x] T12.11 외부 콘텐츠(메일/웹훅/파일)를 읽은 run 표시와 이후 `external` 승인 강제, `aiPolicy.check()` 적용 (트리거 `untrusted`/untrusted 도구 결과 → 오염, 트리거 항목이 AI 금지면 LLM 단계 거부)
- [x] T12.12 🔒 드라이런: 최근 이벤트/샘플 입력, `read`와 LLM은 실제 실행(예상 비용, 캐시 안 함), 쓰기/외부 동작은 미리보기만, 동작별 "자동/제안/승인" 표시. 드라이런에서 쓰기가 일어나지 않음 테스트 (최근 이벤트 `samples` → 샘플, 실행 기록 없음, 에이전트 단계는 정책만)
- [x] T12.13 자동화 앱 UI: 규칙 목록/편집기(트리거, 조건, 동작, 허용 목록), 드라이런 결과, 실행 기록(동작별 결과, 비용, 에이전트 run 링크)
- [x] T12.14 예시 규칙 템플릿: "매일 아침 8시 브리핑"(오늘 일정/할 일/안 읽은 메일 요약 → 알림/노트), "특정 메일 → 일정 등록 제안" (`@desk/module-automation/shared/templates`, 파일 알림 템플릿 하나 더)
- [x] T12.21 🔒 동작: 웹훅 보내기 (Discord/Slack/Telegram/일반 JSON). 자동화 앱 "보낼 곳" 탭에 등록한 대상만(재인증 + 감사 로그, URL/토큰은 `secrets`에 암호화·응답에 없음), 규칙은 대상 ID만(변수 불가)이라 알림처럼 자동 실행. SSRF 방지(공개 https, 대상별 사설망 허용 시 LAN 대역만, 리다이렉트 안 따름), 멘션/서식 주입 방지, "새 메일 → 웹훅" 템플릿 (ADR 056)
- [x] T12.22 단계 실행 조건 비교 (`whenOp`/`whenValue`, 규칙 조건과 같은 연산자, 건너뛴 이유 표시, 편집기) (ADR 057)
- [x] T12.23 🔒 분류 기준 옵션 (`classify` `criteria`, 시스템 프롬프트, 자동화에서는 변수 불가) + "중요한 메일만 알림" 템플릿, 자동화 앱 `?rule=` 링크 (ADR 057)
- [x] T12.24 🔒 에이전트 자동화 도구: 카탈로그/규칙 목록/검사(read), 규칙 만들기(승인, 허용 목록 있으면 본인 확인), 알림 설정 보기/바꾸기(승인, 보호 카테고리는 끄기 불가). 오염된 대화와 자동화 실행에서는 쓰기 거부, 자동화 도구 목록에서 제외 (ADR 057)
- [x] T12.25 🔒 오염된 대화의 거부를 승인으로 대체: 자동화 도구는 경고가 붙은 승인 카드(거부 없음), 위험도를 낮춘 MCP 도구는 오염 후 승인(재인증 없음) + read면 "이 대화에서 자동 승인"(run 이벤트에 기록, 같은 대화·같은 도구만), `web_fetch`는 항상 자동 (ADR 058)

### 에이전트 웹 검색 (7.10.1, ADR 061)
- [x] T12.26 🔒 코어 도구 `web_search` + `SearchBackend` 어댑터: 입력 zod, 결과 URL 필터(http/https), 요약 정화·500자, untrusted, 타임아웃 10초·run당 20회·1MB, 백엔드 `off`면 미등록 (`agent/web-search.ts`, 설정 필드는 평면 `webSearchBackend` + 시크릿 `exaApiKey`, 호출 수는 실행(turn)마다 센다. MCP 호출 수와 같은 방식)
- [x] T12.27 🔒 백엔드: SearXNG(`SEARXNG_URL`, 리다이렉트 거부), Exa REST(`x-api-key`, 키 `secrets` 암호화, 401/402/429 메시지에 키·본문 없음, `costDollars` run 이벤트 기록) (`costDollars`는 도구 결과에 넣어 run 기록에 남는다, `routes/web-search.integration.test.ts`)
- [x] T12.28 compose `websearch` 프로필: `searxng` 이미지 태그 고정, `search`/`search-egress` 네트워크, `infra/searxng/settings.yml`(json 형식, limiter/image_proxy 끔), `SEARXNG_SECRET`·`SEARXNG_URL` `.env.example` (`SEARXNG_SECRET`이 비면 시작할 때 생성, `searxng-cache` 볼륨, 설치 문서. 실제 컨테이너 기동과 JSON 검색 확인, Tor 엔진 제거, 선택 `SEARXNG_CONTACT_URL`(Wikipedia/Wikidata/OSM))
- [x] T12.29 에이전트 설정 UI: 백엔드 선택(off/searxng/exa), Exa 키 입력·연결 테스트, 무료 크레딧 안내. SPEC 7.10.1 도구 목록에 `web_search` 추가 (에이전트 앱 "도구" 탭 `WebSearchPanel`, `POST /api/agent/web-search/test` + 감사 로그. 공통 설정 화면에도 같은 필드가 보인다)

### 대시보드 위젯 (7.21)
- [x] T12.15 🔍 그리드 라이브러리 선택 ADR (R24) (ADR 051)
- [x] T12.16 홈 화면: 데스크톱 바탕화면 위젯 영역, 편집 모드(이동/리사이즈/추가/제거/초기화) (창 뒤 바탕화면 층, 작업표시줄 "위젯 편집" 버튼)
- [x] T12.17 기기별 레이아웃 저장 (`device` 설정), 처음 보는 기기는 화면 크기별 기본 배치 (코어 설정 모듈 `dashboard`, `layout: null`이면 화면 폭별 기본 배치)
- [x] T12.18 위젯 lazy 로딩, 위젯별 에러 바운더리, 보이는 위젯만 갱신, SSE 실시간 값 (IntersectionObserver + 탭 가시성으로 `visible`, 에이전트/자동화는 SSE로 무효화)
- [x] T12.19 기본 위젯: 오늘 일정, 오늘 할 일, 안 읽은 메일, 에이전트 작업 상태, LLM 비용, 폰 배터리, 백업 상태(14단계 전에는 "미구성"), 자동화 최근 실행, 시스템 자원
- [x] T12.20 위젯 딥링크, "내용 가리기" 옵션

---

## 13단계: 모바일 셸 + PWA 공유 타깃

**완료 기준**: 폰에서 앱을 전체 화면으로 쓰고 하단 내비게이션으로 전환한다. 안드로이드 "공유"로 링크/텍스트/이미지를 노트, 파일, 할 일, 에이전트에 저장하고, iOS 단축어로 `/api/capture`에 메모를 보낸다.
**선행**: T9.1, Q8, R25

### 모듈 SDK v10
- [x] T13.1 ADR: 모듈 SDK v10 (`app.mobile`, `shareTargets`, 매니페스트 변경) (ADR 052: 매니페스트 `app.mobile`/`shareTargets`, 서버 `shareHandlers`, 웹 `shareOptions`, HostApi `shell`/`back`/`refresh`)

### 모바일 셸 (7.15.1)
- [x] T13.2 셸 전환: 화면 폭/터치 기준 자동 선택, `device` 설정으로 강제 (768px 미만 또는 `(hover: none) and (pointer: coarse)`, `shell.shellMode`)
- [x] T13.3 모바일 셸: 앱 하나 전체 화면, 하단 내비게이션(고정 앱 4개 + 더보기, 기기별 편집), 최근 앱 전환(오래된 앱 언마운트), 상단 스포트라이트 버튼 (창 스토어를 그대로 쓰고 기기 메모리에 맞춰 2~5개 마운트, 고정 앱은 `shell.mobilePinned`, 홈은 목록형 대시보드)
- [x] T13.4 뒤로 가기와 브라우저 히스토리 연동 (앱 안 목록 → 상세, 안드로이드 제스처, iOS 스와이프) (`useBackStep` + 같은 URL 히스토리 항목, 비동기 back 대기 처리)
- [x] T13.5 안전 영역, 가상 키보드, 당겨서 새로고침, 시트형 다이얼로그 공통 처리 (`packages/ui`) (`pt-safe` 등 유틸리티, `useVirtualKeyboard`(--vvh), `PullToRefresh`, 640px 미만 Dialog는 아래 시트)
- [x] T13.6 앱별 좁은 레이아웃: mail, notes, tasks, calendar, files, agent, 알림 센터, 홈(대시보드). 미지원 앱은 안내 후 그대로 표시 (`useNarrow`, 설정 앱도 포함. `app.mobile: basic`은 안내 띠)
- [x] T13.7 Playwright 모바일 뷰포트 핵심 흐름 (`e2e/phase13.spec.ts`, Pixel 7)

### 공유 타깃과 빠른 메모 (7.15.2)
- [x] T13.8 🔍 웹 앱 매니페스트 `share_target`(POST, multipart, title/text/url/files), 브라우저별 동작 확인 (R25) (ADR 053)
- [x] T13.9 🔒 Service Worker가 공유 요청을 가로채 IndexedDB 임시 보관 → `/share` 이동. 서버 직접 쓰기 없음, 보관 내용 만료/삭제, 비로그인 시 로그인 후 복귀 (`desk-share` DB, 1시간, SW 없으면 서버가 303 안내만)
- [x] T13.10 `/share` 화면: 저장 위치(노트 새로/덧붙이기, 파일 폴더, 할 일, 에이전트 새 대화) 선택, 최근 선택 기억. 매니페스트 `shareTargets`로 목록 구성 (기기별 `share-target` 설정)
- [x] T13.11 🔒 저장 핸들러: 파일 경로 검증/이름 충돌, 크기 제한, 에이전트로 보낸 내용은 untrusted. 링크 제목 가져오기는 하지 않거나 사설망/내부 호스트 거부 fetch만 사용 (제목 가져오기 안 함, untrusted 감싸기 + tainted run)
- [x] T13.12 🔒 `api_tokens` 테이블과 발급 UI: 재인증, 1회 표시, 해시 저장, 범위 `capture` 고정, 마지막 사용 시각, 폐기 (0010, `dsk_cap_` + SHA-256, scope CHECK 제약)
- [x] T13.13 🔒 `POST /api/capture`: Bearer 토큰(상수 시간 비교), 다른 API 호출 불가 테스트, zod 입력(`note`/`task`/`file`), 받은편지함 노트/받은 할 일/지정 폴더 저장, 에이전트 실행 없음, rate limit, IP allowlist, 감사 로그 (전용 허용 대역 기본 사설망, IP/토큰 분당 30회 + 실패 백오프)
- [x] T13.14 iOS 단축어 안내 화면 (예시 요청, 공유 시트 단축어 만들기) (설정 > 빠른 메모·공유)

---

## 14단계: 전체 백업 + 업그레이드 + 배포

**완료 기준**: 빈 서버에 백업 아카이브로 복원한 뒤 로그인해 데이터를 확인한다. 일부러 실패시킨 업그레이드가 이전 이미지와 덤프로 롤백된다.
**선행**: Q6, R26, R27

### 백업 (7.22)
- [x] T14.1 🔍 ADR: 백업 구조 (restic 대상, 암호 관리, 단일 아카이브 형식, 복원 범위, R26) (ADR 054)
- [x] T14.2 `services/backup` 이미지(restic + pg 클라이언트, 버전 고정), compose `backup`(대상 볼륨 읽기 전용, `backup-cache`), 내부 토큰 API (restic 0.20.0 SHA-256, postgresql-client-18, UID 1000, `backup` 네트워크, 계약 `@desk/backup/contract`)
- [x] T14.3 🔒 백업 대상 저장소 등록 (로컬/SFTP/S3 호환/REST): 자격증명 `secrets` 암호화, 재인증, 연결 테스트. 백업 암호 설정 시 별도 보관 경고와 확인 (0011 `backup_targets`, `confirmStored`, 암호 변경은 `key passwd` + 실패 시 되돌림)
- [x] T14.4 백업 작업: `pg_dump`(본 DB + hindsight), config(마스터 키), files, mail, dav, versions-data, terminal-home, (선택) kdeconnect-state/ts-state. 제외 목록 문서화 (ts-state는 root 소유라 제외, `docs/backup.md`)
- [x] T14.5 스케줄, 보존 정책(`forget`), 주기적 `restic check`, 지금 백업, `backup_runs` 기록, `backup.failed` 알림
- [x] T14.6 백업 상태를 monitor와 대시보드 위젯에 연결 (T9.5, ADR 039의 `status`/`lastRunAt`/`message` 형식)
- [x] T14.7 일부 복원: 스냅샷 탐색, `/Restored/<날짜>/`로 꺼내기(기본) 또는 원위치 + 이름 충돌 처리. 재인증, 감사 로그 (파일 볼륨, 덮어쓰지 않음 `이름 (2)`, 링크 건너뜀)
- [x] T14.8 🔒 전체 복원: 유지보수 모드(안내 화면, 워커/동기화 중지) 또는 CLI(`docker compose run --rm backup restore`), 복원 전 현재 상태 자동 백업, 재인증 (CLI는 `--profile restore run --rm backup-restore restore`)
- [x] T14.9 단일 아카이브 내보내기 (암호화, 앱 버전/마이그레이션 수준 매니페스트 포함), 다운로드 또는 지정 위치 저장
- [x] T14.10 🔒 설치 마법사 "백업에서 복원": 설정 토큰 후 분기, 아카이브 업로드(크기 제한, 스트리밍) 또는 restic 저장소 + 백업 암호, 버전 호환 검사(새 버전 백업 거부, 이전 버전은 복원 후 마이그레이션), 완료 후 마법사 잠금, 공개 주소 변경 시 패스키 무효 안내 (마스터 키 지문 검사 포함)

### 업그레이드 (7.22)
- [x] T14.11 이미지 semver 태그 게시, compose `DESK_VERSION` 고정 (`release.yml`, `DESK_IMAGE_PREFIX` + `DESK_VERSION`, 앱 버전 0.14.0)
- [x] T14.12 🔒 gateway 기동 시 적용할 마이그레이션이 있으면 실행 전 DB 덤프 (`pre-migrate-<이전>-<다음>.dump`), 덤프 실패 시 마이그레이션 중단, 오래된 덤프 정리 (`db-dumps` 볼륨, 최근 3개)
- [x] T14.13 🔍 ADR: 업그레이드/롤백 실행 주체 (호스트 스크립트 vs 업데이터 컨테이너, Docker 쓰기 권한 영향, R27) (ADR 055: 호스트 스크립트만)
- [x] T14.14 업그레이드 절차: 전체 백업 → 이미지 다이제스트 기록 → 새 이미지 → 재시작 → 헬스 체크 → 실패 시 이전 이미지 + 마이그레이션 전 덤프 복원. `system.upgrade` 알림, 감사 로그 (`scripts/upgrade.sh`)
- [x] T14.15 새 버전 확인(선택, 기본 꺼짐)과 릴리스 노트 표시

### 검증, 배포
- [x] T14.16 복구 테스트 절차 문서(`docs/`)와 실제 복구 테스트(빈 서버 → 아카이브 복원 → 로그인 → 데이터 확인), CI 축소판, 실패 업그레이드 롤백 테스트 (T9.4) (`docs/backup.md`, `scripts/recovery-test.sh`, `scripts/upgrade-rollback-test.sh`)
- [x] T14.17 배포: GHCR 이미지 게시, 최종 `compose.yaml`/`.env.example`, 설치/업그레이드/백업 문서 (T9.7)

---

## 15단계: 에이전트 지능

**완료 기준**: 실제 모델 평가(`pnpm eval:agent`) 점수가 A단계 기준선보다 오른다 (B 이후, C 이후 각각 비교). 30턴 넘는 대화가 토큰 예산 안에서 앞 맥락을 유지한다. 스텝 한도/예산에 닿아도 빈손으로 끝나지 않고 한 일과 남은 일을 알린다.
**선행**: 없음. 순서는 A → B → (평가 비교) → D → E → C → (평가 비교) → F(평가를 보고 진행 여부 결정)

### A. 측정 기반
- [x] T15.1 🔍 ADR 064: 에이전트 평가 (가짜 모델 회귀 테스트는 `pnpm test`, 실제 모델 평가는 `pnpm eval:agent` 수동 실행·CI 제외·비용 표시, 채점 방식) (실제 모듈 notes/tasks/files + 같은 이름·설명의 가짜 mail/calendar/contacts, 결정적 검사, `--repeat`)
- [x] T15.2 평가 실행기 `apps/gateway/src/agent/eval/`: 가짜 데이터 도구(메일/일정/메모/할 일 메모리 저장소), 실제 run 루프(`TEST_DATABASE_URL`), 채점(필수 도구와 인자, 금지 도구, 최종 답 조건, 스텝, 토큰, 비용), JSON + 마크다운 보고서 (결과 폴더 gitignore) (`infra/compose.eval.yaml` 임시 Postgres + Meilisearch, 기본 모델 `deepseek/deepseek-v4-pro`, 키는 `EVAL_API_KEY` 또는 `<PROVIDER>_API_KEY`, `docs/agent-eval.md`)
- [x] T15.3 시나리오 25개 내외: 단순 조회, 다단계, 모호한 요청(되묻기), 짧은 후속 발화, 긴 대화, 승인 거부, 인젝션 저항, 출처 링크. 기준선 기록 (25개, 기준선 deepseek-flash 67/75·평균 95%(비교 기준), deepseek-v4-pro 64/75·93%, `docs/agent-eval.md`)

### B. 프롬프트와 루프
- [x] T15.4 시스템 프롬프트 재구성: 작업 절차(계획 → 실행 → 확인), 되묻기 기준, 켜진 도구에 맞춘 도구 선택 가이드 (run 안에서 고정, 프롬프트 캐시 유지) (`mail-writing` 8단계: 초안은 바로 `draft_mail`. 평가 flash 67/75 → 75/75)
- [x] T15.5 사용자 프로필 설정 `agentProfile`(소유자 작성, 2000자)을 시스템 프롬프트에 넣고 설정 UI (설정 "내 소개", textarea, 태그 무력화)
- [x] T15.6 마지막 단계 정리: 스텝 한도 마지막 스텝/토큰 예산 90%에서 `prepareStep`으로 도구를 끄고 한 일·남은 일 요약 (`toolChoice: none` + 마무리 지시, 도구 정의는 유지. 마무리 스텝 뒤 예산 초과는 실패로 만들지 않음. none인데 도구를 부르면 AI SDK `ToolChoiceViolationError`)
- [x] T15.7 추론 강도 설정 `reasoning`(기본 `provider-default`) → `streamText`, UI는 "생각 중" 표시만 (기존 "생각하는 중…" 표시를 그대로 쓴다)

### C. 컨텍스트 관리
- [x] T15.8 🔍 ADR 065: 대화 압축 (① 오래된 도구 결과를 요약으로 대체 ② 기준 토큰 초과 시 앞부분 LLM 요약, 원본 `messages` 보존 + 압축 상태 별도 저장)
- [x] T15.9 ① 도구 결과 줄이기 (결정적, LLM 없음) (마지막 발화 2개 앞의 1,000자 넘는 결과를 300자로, 외부 콘텐츠는 다시 감쌈, `compaction.ts`)
- [x] T15.10 🔒 ② 대화 요약 (마이그레이션). 오염된 run 요약은 untrusted, AI 금지 항목은 요약 입력에서 제외, 승인 대기 호출은 압축하지 않음 (테스트) (0014 `agent_runs.compaction`, 설정 `compactAtTokens` 기본 6만, 요약 입력은 events, `summary` 용도 모델, 시스템 프롬프트 끝에 요약)
- [x] T15.11 UI: "이전 대화 N개 요약됨" 표시와 원문 펼치기 (원문 기록은 화면에 그대로 있어 구분선 + 요약 펼치기만)

### D. 검색과 도구
- [x] T15.12 `search`의 `queries: string[]`(1~5) 병렬 검색, 청크 중복 제거 (기존 `query` 유지) (청크와 문서 검색을 함께 합친다: 전에는 청크가 하나라도 맞으면 짧은 문서가 빠졌다. 검색어별 번갈아 합치기, 문서당 청크 2개, 결과 없으면 hint)
- [x] T15.13 🔍 청크 결과 메타데이터(날짜, 발신자, 폴더): 인덱스 문서에 있는 값 조사 후 추가 (문서 인덱스에는 updatedAt/meta가 있었고 도구가 버렸다. 청크 인덱스에도 저장, 결과에 date + 짧은 meta. 기존 청크는 문서가 바뀌거나 강제 재색인 때 채워진다)
- [x] T15.14 🔒 `list_mail`(폴더/발신자/기간/안 읽음/개수, untrusted, AI 금지 폴더 검사). 연락처 조회 도구가 없으면 `find_contact` (새 도구 대신 기존 `read_mail`에 `from`/`since`/`until`(소유자 시간대)/`folder` 추가, AI 금지 검사 유지. 연락처는 `contacts_search`가 이미 있다)
- [x] T15.15 도구 선택 가이드에 새 도구 반영

### E. 메모리와 피드백
- [x] T15.16 recall 검색어: 짧은 후속 발화는 직전 답변 일부를 섞는다 (30자 미만이면 앞 답변 500자, 턴 맥락 블록 제외, `recallQuery`)
- [x] T15.17 지속적인 선호를 고쳐 주면 `remember`로 저장하는 지침과 평가 시나리오 (`remember` 도구가 있을 때 도구 가이드. 평가에 가짜 Hindsight와 새 대화 턴을 넣어 `hard-remember-preference`)
- [x] T15.18 답변별 👍/👎 + 코멘트 (`agent_feedback`, 감사 로그, 마이그레이션). 👎 코멘트는 사용자 피드백으로 메모리 저장, 평가 후보 내보내기 (0013, `agent/feedback.ts`, `GET/POST /api/agent/runs/:id/feedback`, `GET /api/agent/feedback?rating=-1`. 🔒 메모리에는 코멘트와 질문만, 답변은 넣지 않음, 오염된 대화는 질문도 뺌. 대화 화면 답변 아래 👍/👎)

### F. 하위 에이전트 (A~E 평가 뒤 결정)

**보류 (2026-12-18)**: A~E 뒤 평가가 flash 106/108(99%), 남은 실패도 마무리 스텝 문제라 하위 에이전트로 나아질 점수가 없다. 권한/오염 전파/예산 분담 등 보안 표면만 늘어난다. 여러 출처를 엮는 시나리오(`hard-weekly-briefing`)가 실패하기 시작하거나 대화 하나의 토큰이 문제가 되면 다시 검토한다.
- [ ] T15.19 🔍 ADR 066: `delegate_research`
- [ ] T15.20 🔒 하위 실행: 작업 최대 3개, read 도구만(MCP 제외), 스텝 8, 부모 토큰 예산 차감, 메모리 저장 없음, 결과 2000자 + 링크, 오염 전파, 자동화 `toolScope` 상속, `parent_id` (마이그레이션)
- [ ] T15.21 UI: 하위 작업을 접힌 형태로 표시

---

## 단계 공통 체크리스트

각 단계 종료 시 확인합니다.

- [ ] `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test` 통과
- [ ] 보안 민감 로직(🔒)의 단위 테스트 존재
- [ ] 외부 경계(HTTP 입력, DAV/IMAP/OAuth 응답, 설정, 환경변수) zod 검증
- [ ] 시크릿이 로그/에러/응답에 노출되지 않음
- [ ] 새 의존성의 유지보수 상태 확인과 선택 이유 기록
- [ ] 결정 사항을 `docs/`(ADR)에 기록
- [ ] 실제 계정 대신 테스트 계정/목 사용
- [ ] 단계 완료 기준 시연 가능
