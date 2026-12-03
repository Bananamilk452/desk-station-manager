# Personal Web Desktop: 작업 목록 (TASK)

> `SPEC.md`(v5)를 기준으로 만든 구현 작업 목록입니다.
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
| R7 🔍 | KDE Connect 연락처 플러그인 접근 방법 (연락처 가져오기 경로 1). 3단계에서 8단계로 미룸 (ADR 021) | 7.5, 7.13 | 3단계(해당 경로는 8단계로 미뤄도 됨) |
| R8 ✅ | mbsync 양방향 플래그 동기화 vs ImapFlow 직접 구현 → ImapFlow (ADR 023) | 7.6 | 4단계 |
| R9 ✅ | Gmail API/SMTP로 별칭(Mailgun SMTP 연결) 발송 시 실제 라우팅과 보낸편지함 저장 여부, `sendAs.list` scope (ADR 025: 문서 + 목 E2E 확인, 실계정 최종 확인 절차는 `docs/mail.md`) | 7.6 | 4단계 |
| R10 ✅ | Meilisearch 한국어 토크나이저 지원 범위, 공식 이미지 포함 여부 (ADR 026: 공식 이미지에 lindera + ko-dic 포함, 부분 일치/초성 보완) | 7.7 | 5단계 |
| R11 ✅ | `chrono-node` 한국어 지원 범위와 자체 파서 보완 방안 (ADR 028: 2.10.3에 ko 없음 → 자체 한국어 파서 + chrono en) | 7.8 | 5단계 |
| R12 🔍 | AI SDK 현재 provider 목록, 커뮤니티 provider 패키지명, usage/미들웨어 API | 7.9 | 6단계 |
| R13 🔍 | LLM 모델 가격 데이터 출처와 라이선스 | 7.9 | 6단계 |
| R14 🔍 | 호스트 지표 수집 방법 (`systeminformation` 등, 컨테이너 내부에서의 정확도) | 7.14 | 7단계 |
| R15 🔍 | KDE Connect 헤드리스 구동, D-Bus 인터페이스 | 7.13 | 8단계 |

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
- [ ] (8단계) KDE Connect 연락처 가져오기 → T8.x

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

### packages/llm (7.9)
- [ ] T6.1 🔍 provider 레지스트리 구조: `providerId → { package, factory, 설정 스키마, 모델 목록 방식 }` (R12)
- [ ] T6.2 공식/커뮤니티 provider 등록 (추가는 의존성 + 레지스트리 항목만으로 끝나게)
- [ ] T6.3 OpenAI 호환 provider (`@ai-sdk/openai-compatible`): baseURL, API 키, 커스텀 헤더, 모델 ID
- [ ] T6.4 `getModel(purpose)` 팩토리, `wrapLanguageModel` 사용량 미들웨어 항상 적용
- [ ] T6.5 `llm_providers`, `llm_models`, `model_prices`, `llm_usage` 테이블
- [ ] T6.6 usage 기록: 입력/출력/캐시/추론 토큰, 비용, 단가 스냅샷, 용도, run ID. 스트리밍 중단/실패 부분 사용량 포함
- [ ] T6.7 단가 없는 모델은 비용 null ("단가 미설정"), 0으로 가정하지 않음
- [ ] T6.8 🔍 알려진 모델 단가 초기값 (R13)
- [ ] T6.9 예산: 월 한도, 80%/100% `llm.budget` 알림, 100% 자동 차단 옵션

### modules/llm-settings
- [ ] T6.10 provider 추가/삭제, 키 입력(암호화), 연결 테스트
- [ ] T6.11 모델 등록 (수동 / 목록 조회), 단가 편집
- [ ] T6.12 용도별 기본 모델 지정 (에이전트, 빠른 작업, 요약 등)
- [ ] T6.13 비용 대시보드: 일/주/월, 모델별, 용도별, run별 합계와 추이
- [ ] T6.14 설치 마법사 선택 단계에 LLM provider 연결 연결

### agent (7.10)
- [ ] T6.15 `agent_runs`, `agent_approvals` 테이블
- [ ] T6.16 AI SDK tool-calling 루프를 워커 작업으로 실행 (브라우저를 닫아도 지속)
- [ ] T6.17 SSE 스트리밍, 중지/재개
- [ ] T6.18 매니페스트 `agentTools` → AI SDK `tool()` 자동 등록 (zod 입력)
- [ ] T6.19 모듈별 도구: `search`, `read_mail`, `list_events`, `create_note`, 연락처 조회 등
- [ ] T6.20 🔒 위험도 등급 집행: `read` 즉시 / `write` 미리보기 + 승인 / `destructive`·`external` 승인 + 패스키 재인증
- [ ] T6.21 🔒 승인 시 실행 일시정지, `agent.approval` 알림(토스트 + Push, 승인/거부 액션). `external`은 앱에서 재인증 후 처리
- [ ] T6.22 🔒 프롬프트 인젝션 방어: 도구 결과 `<untrusted_content>` 래핑, 시스템 프롬프트 지시, 외부 콘텐츠를 읽은 뒤의 `external` 호출은 항상 승인
- [ ] T6.23 최대 스텝 수, 실행 시간, 토큰 예산 제한
- [ ] T6.24 모든 도구 호출 감사 로그
- [ ] T6.25 키워드 RAG: 검색 도구 반복 호출, 답변에 출처 딥링크 표시
- [ ] T6.26 `agent.completed` 알림
- [ ] T6.27 에이전트 UI: 대화, 실행 기록, 도구 호출 표시, 승인 카드
- [ ] T6.28 스포트라이트 `?` 연결, 기존 LLM 기능(요약, 일정 파싱) `getModel` 경유

---

## 7단계: terminal + monitor

**완료 기준**: 재인증 후 터미널을 열고, 컨테이너 상태를 확인한다.

### terminal (7.12)
- [ ] T7.1 `services/terminal` 이미지: Node + `node-pty` WS 서버, git/node/일반 CLI 도구
- [ ] T7.2 홈 디렉터리 볼륨 영속화 (`terminal-home`), 파일 볼륨 선택 마운트
- [ ] T7.3 🔒 Gateway WS 프록시 (`@hono/node-ws`), 세션 시작 시 재인증, 내부 토큰으로 terminal 서비스 인증
- [ ] T7.4 세션 기록(감사 로그), 유휴 타임아웃, 동시 세션 수 제한
- [ ] T7.5 `xterm.js` 프론트 (리사이즈, 복사/붙여넣기)
- [ ] T7.6 호스트 셸 직접 접근 기본 비활성 확인
- [ ] T7.7 스포트라이트 `!` 실행 연결, 에이전트 터미널 도구(`destructive`)

### monitor (7.14)
- [ ] T7.8 compose `docker-proxy` (읽기 전용 docker-socket-proxy)
- [ ] T7.9 `dockerode`로 컨테이너 상태, CPU/메모리, 로그 tail
- [ ] T7.10 🔍 호스트 지표 (R14), 디스크 사용량
- [ ] T7.11 LLM 비용 요약 위젯, 백업 상태 위젯
- [ ] T7.12 매니페스트 `health()` 결과 표시

---

## 8단계: kdeconnect

**완료 기준**: 폰 알림/파일 전송/연락처 가져오기가 동작한다.
**선행**: R15, R7 조사 ADR

- [ ] T8.1 🔍 ADR: 헤드리스 구동, D-Bus 인터페이스, 연락처 플러그인 접근 (R15, R7)
- [ ] T8.2 compose `tailscale` 사이드카 (`TS_USERSPACE=false`, `/dev/net/tun`, `NET_ADMIN`, `ts-state` 볼륨, internal 네트워크 연결)
- [ ] T8.3 `services/kdeconnect` 이미지: `dbus-run-session`으로 kdeconnectd 구동, `network_mode: service:tailscale`
- [ ] T8.4 D-Bus ↔ JSON/WebSocket 브리지 (`dbus-next`), 내부 인증
- [ ] T8.5 페어링 정보/인증서 영속화 (`kdeconnect-state`)
- [ ] T8.6 폰 tailnet IP 등록 UI, 페어링 흐름
- [ ] T8.7 기기 상태/배터리, 핑
- [ ] T8.8 폰 알림 보기 → 알림 센터 미러링 (`kdeconnect.phone`)
- [ ] T8.9 파일 보내기/받기 (files 연동), 에이전트 도구 `send_phone_file`
- [ ] T8.10 클립보드 동기화
- [ ] T8.11 연락처 가져오기 (일회성 + 수동 재동기화), contacts 중복 병합 흐름 재사용
- [ ] T8.12 (후순위) 문자, 원격 입력

---

## 9단계: 다듬기

**완료 기준**: 백업 복구 테스트를 통과한다.

- [ ] T9.1 PWA: manifest, Service Worker 앱 셸 캐시, 설치 안내
- [ ] T9.2 성능: 번들 분석, 코드 분할 점검, 목록 가상화 점검, 쿼리 인덱스 점검
- [ ] T9.3 compose `backup` 서비스 (restic): `pg_dump`, files, mail, dav, config(마스터 키 포함), terminal-home
- [ ] T9.4 복구 테스트 절차 문서 (`docs/`)와 실제 복구 테스트
- [ ] T9.5 백업 상태를 monitor 위젯에 연결
- [ ] T9.6 Playwright 핵심 흐름: 마법사, 로그인, 창 열기, 파일 업로드, 에이전트 승인
- [ ] T9.7 배포: GHCR 이미지 게시, 최종 `compose.yaml`/`.env.example`, 설치 문서
- [ ] T9.8 (선택) MCP 서버 엔드포인트: 토큰 인증, 동일한 위험도 승인 정책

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
