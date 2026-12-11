# 사용자 결정 기록

SPEC 12절의 사용자 확인 사항과 그 밖의 사용자 결정을 기록한다. 구현 결정의 근거는 `docs/adr/`에 있다.

## SPEC 12절 확인 사항 (2026-12-03 답변)

| ID  | 질문                                                                      | 필요 시점   | 답변                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | 공개 주소/도메인 계획 (HTTPS, OAuth, 패스키가 이것에 의존)                | 3, 4단계 전 | **도메인 + Caddy 자동 HTTPS** (compose `caddy` 프로필, ADR 011)                                                                                                      |
| Q2  | 사용할 외부 서비스 목록 (Gmail, Outlook, Google Calendar, 회사 계정 여부) | 3단계 전    | **Gmail, Google Calendar, Google 연락처, Outlook/Microsoft 365 메일, Outlook 캘린더, 일반 IMAP/SMTP, iCloud/Nextcloud 등 CalDAV**. 회사/학교 계정은 쓰지 않음        |
| Q3  | Mailgun 사용 방식: Gmail 별칭 경유 유지 vs 직접 발송 전환                 | 4단계 전    | **Gmail 별칭 경유 유지 (방식 A)**                                                                                                                                    |
| Q4  | 메일 변경(읽음/삭제)을 원본 서버에 반드시 반영해야 하는지                 | 4단계 전    | **반드시 양방향 반영** (읽음/별표/이동/삭제)                                                                                                                         |
| Q5  | 할 일을 폰 할 일 앱(DAVx⁵ + tasks.org 등)과 동기화해야 하는지             | 10단계 전   | **동기화하지 않음, Postgres만** (2026-12-06 답변, ADR 043)                                                                                                           |
| Q6  | 백업 저장 위치 (별도 디스크, NAS(SFTP), S3 호환 등)                       | 14단계 전   | **S3 호환 클라우드** (2026-12-08 답변, ADR 054). 네 종류(로컬/SFTP/S3/REST)를 모두 지원하고 검증·문서 기본값은 S3 호환. 업그레이드는 **호스트 스크립트만** (ADR 055) |
| Q7  | 공유 링크를 인터넷(사설망 밖)에서 받게 할 계획이 있는지                   | 11단계 전   | **인터넷 공개를 기본으로** (2026-12-07 답변, ADR 048). 공유 경로(`/s/*`)만 별도 허용 대역 기본 `0.0.0.0/0`, `::/0`, 메인 화면/API는 사설망 그대로                    |
| Q8  | 사용하는 폰 종류 (안드로이드 공유 타깃 / iOS 단축어 중 먼저 검증할 것)    | 13단계 전   | **둘 다** (2026-12-07 답변, ADR 053). 안드로이드 공유 타깃과 iOS 단축어(`/api/capture`)를 같은 비중으로 구현·검증                                                    |

### 답변에 따른 후속 작업

- **Q1**: 운영 배포는 `docker compose --profile caddy`, `PUBLIC_ORIGIN=https://<도메인>`, `TRUST_PROXY=true`. 3단계의 OAuth 조건(HTTPS)을 그대로 만족한다.
  실제 Google/Microsoft 계정 연동은 도메인/HTTPS가 준비된 뒤 `docs/accounts.md`대로 확인한다.
- **Q2**: Outlook 캘린더를 쓰므로 **T3.20(Microsoft Graph 캘린더)을 3단계 PR에 넣어 구현했다** (ADR 022).
  회사 계정을 쓰지 않으므로 Microsoft 테넌트는 `consumers`를 권장한다.
- **Q3**: 4단계 T4.16(방식 A)을 기본으로 구현한다. API/SMTP로 보낼 때 별칭 SMTP 라우팅과 보낸편지함 저장(R9)은 **테스트 계정으로 실제 확인**하고, 안 되면 다시 묻는다. 방식 B/C(T4.17~T4.19)는 대비책으로 둔다.
  → 4단계에서 Gmail API 문서(`sendAs.smtpMsa`)와 목 Gmail E2E로 확인했다 (ADR 025). 사용자의 테스트 Gmail로 하는 최종 확인은 `docs/mail.md` 절차로 남겼다.
- **Q5**: R21은 Postgres 원본으로 정했다(ADR 043). 칸반 순서, 하위 작업, 링크, 완료일 기준 반복을 VTODO에 맞추지 않아도 된다. 나중에 필요하면 읽기 전용 VTODO 내보내기를 별도 ADR로 더한다.
- **Q7**: SPEC 7.19는 공유 경로 허용 대역의 기본값을 "메인 allowlist와 같음"으로 적었지만, 답변에 따라 공유 경로만 인터넷을 기본으로 한다. 기능 자체는 여전히 기본 꺼짐(켜기는 재인증)이고, 설정 화면은 허용 대역이 사설망 밖을 포함하면 경고를 보여 준다. 리버스 프록시(Caddy) 뒤에서는 `TRUST_PROXY=true`여야 접근 기록의 IP가 맞다.
- **Q6**: E2E와 복구 테스트는 S3 호환 대역(Versity S3 Gateway, `compose.e2e.yaml`의 `mock-s3`)으로 돈다. 실제 공급자(Backblaze B2, Cloudflare R2 등) 설정 예는 `docs/backup.md`. 업그레이드/롤백 실행 주체(R27)는 사용자 선호대로 호스트 스크립트만 두고 컨테이너에 Docker 쓰기 권한을 주지 않는다.
- **Q4**: R8(mbsync vs ImapFlow) 결정에서 양방향 플래그 동기화가 필수 조건이다. T4.11은 원본 서버 반영을 기본 동작으로 한다 (삭제는 확인 단계, SPEC 10절 8항).

## 결정됨

| 날짜       | 결정                                                                                                                                        | 근거         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-12-02 | 검색 엔진은 Meilisearch만 쓴다. pg_bigm과 커스텀 Postgres 이미지는 쓰지 않는다.                                                             | ADR 002      |
| 2026-12-02 | 패키지 매니저는 pnpm 12를 쓴다 (로컬 corepack 업그레이드).                                                                                  | ADR 004      |
| 2026-12-02 | UI 컴포넌트는 shadcn/ui(Radix, `radix-nova`)를 `packages/ui`에 설치해 쓴다.                                                                 | ADR 008      |
| 2026-12-02 | 기본 테마는 사쿠라(벚꽃) 색 기반 (라이트/다크 모두).                                                                                        | ADR 008      |
| 2026-12-02 | 기본 글꼴은 Pretendard (자체 호스팅).                                                                                                       | ADR 008      |
| 2026-12-02 | 인증은 better-auth 대신 자체 구현을 유지한다.                                                                                               | ADR 007      |
| 2026-12-03 | 모듈 SDK v2: kv/이벤트/작업 큐/경로/재인증 헤더/`app.opens`를 추가한다.                                                                     | ADR 012      |
| 2026-12-03 | 업로드는 tus 대신 자체 청크 프로토콜, 파일 작업은 인프로세스 작업으로 처리한다.                                                             | ADR 013      |
| 2026-12-03 | SMB 계정은 gateway가 쓰는 smbpasswd 공유 파일(NT 해시)로 관리한다.                                                                          | ADR 016      |
| 2026-12-03 | 연결된 계정은 gateway 코어 서비스로 두고 모듈 SDK v3(`ctx.accounts` 등)로 연다.                                                             | ADR 017      |
| 2026-12-03 | OAuth는 사용자가 등록한 클라이언트 + PKCE, HTTPS/localhost에서만 켠다.                                                                      | ADR 018      |
| 2026-12-03 | 반복 일정은 ical.js로만 계산한다 (`rrule` 미채택). 캘린더 UI는 FullCalendar v7.                                                             | ADR 019      |
| 2026-12-03 | Radicale은 내부 전용, 폰은 `/dav` + DAV 전용 앱 비밀번호로 동기화한다.                                                                      | ADR 020      |
| 2026-12-03 | KDE Connect 연락처 조사(R7)는 8단계로 미룬다.                                                                                               | ADR 021      |
| 2026-12-03 | 공개 주소는 도메인 + Caddy 자동 HTTPS로 한다.                                                                                               | Q1           |
| 2026-12-03 | Outlook 캘린더는 Graph calendarView delta로 회차 단위 동기화한다.                                                                           | ADR 022      |
| 2026-12-03 | Mailgun 별칭은 Gmail 별칭 경유(방식 A)로 보낸다.                                                                                            | Q3           |
| 2026-12-03 | 메일 상태 변경은 원본 서버에 반드시 양방향으로 반영한다.                                                                                    | Q4           |
| 2026-12-03 | 메일 동기화는 mbsync 대신 ImapFlow로 직접 구현한다. 모듈 SDK v4(`ctx.db`).                                                                  | ADR 023      |
| 2026-12-03 | HTML 메일은 서버 DOMPurify로 정화하고 원격 이미지는 서명 프록시로만 연다.                                                                   | ADR 024      |
| 2026-12-03 | 발송은 MailSender 뒤에서, Gmail 별칭은 Gmail API `messages.send`(방식 A).                                                                   | ADR 025      |
| 2026-12-03 | Meilisearch 공식 이미지의 한국어 분석(ko-dic)을 쓰고 부분 일치/초성으로 보완한다.                                                           | ADR 026      |
| 2026-12-03 | 검색 인덱서는 커넥터 `load` + 해시 비교로 멱등 처리한다. 모듈 SDK v5(`ctx.search`).                                                         | ADR 027      |
| 2026-12-03 | 자연어 일정은 자체 한국어 파서 + chrono-node(en). chrono-node ko는 미릴리스.                                                                | ADR 028      |
| 2026-12-03 | 에이전트에 메일/문서/일정 쓰기 도구를 넣는다. 문서 형식은 md, DOCX, PDF 모두.                                                               | ADR 029      |
| 2026-12-03 | 에이전트 스킬은 agentskills.io 형식, Hermes 지시문형 스킬 몇 개만 이식한다.                                                                 | ADR 030      |
| 2026-12-03 | MCP 클라이언트는 원격 + stdio를 지원한다 (stdio는 terminal 컨테이너에서 실행).                                                              | ADR 031      |
| 2026-12-03 | 장기 메모리는 Hindsight를 기본 내장하고 자동 저장한다. 비목표의 임베딩 제외를 좁힘.                                                         | ADR 032      |
| 2026-12-03 | Hermes `microsoft-office`/`pdf` 스크립트를 docrunner 컨테이너에서 타입 도구로 쓴다.                                                         | ADR 033      |
| 2026-12-03 | 문서 범위는 Word, PDF 기본, Excel·PowerPoint. PDF OCR(AGPL/GPL)은 넣지 않는다.                                                              | ADR 033      |
| 2026-12-03 | 위 건들은 우선 문서화만 하고 구현은 6단계(일부 7단계)에서 한다.                                                                             | 사용자       |
| 2026-12-03 | AI SDK v7, provider 레지스트리(공식 21 + 호환 + 커뮤니티 2), 단가는 models.dev.                                                             | ADR 034      |
| 2026-12-03 | 에이전트는 gateway 코어 + 얇은 모듈, 내장 승인 + 서버 재확인(해시 고정).                                                                    | ADR 035      |
| 2026-12-03 | Hindsight 1.3.1 API 이미지 + API 키 + memory 네트워크, `memory` 프로필로 켠다.                                                              | ADR 036      |
| 2026-12-03 | docrunner는 Hermes 2ce45c3 고정, 계약 `tools.json`, LibreOffice 매크로 잠금.                                                                | ADR 037      |
| 2026-12-03 | 터미널은 재인증 + 1회용 티켓 WS, stdio MCP는 terminal 브리지가 등록값만 실행한다.                                                           | ADR 038      |
| 2026-12-03 | monitor는 읽기 전용 docker-socket-proxy + fetch/zod, 호스트 지표는 /proc 직접.                                                              | ADR 039      |
| 2026-12-06 | 폰 연결은 kdeconnectd 25.04(헤드리스) + D-Bus 브리지, 플러그인 6개만, `phone` 프로필.                                                       | ADR 040      |
| 2026-12-06 | KDE Connect 연락처는 kpeoplevcard 캐시를 읽어 연락처 가져오기 흐름에 넣는다(R7).                                                            | ADR 040      |
| 2026-12-06 | D-Bus 라이브러리는 `dbus-next` 대신 유지보수 중인 `@homebridge/dbus-native`.                                                                | ADR 040      |
| 2026-12-06 | 할 일은 Postgres 원본, 폰 할 일 앱 동기화(VTODO)는 하지 않는다.                                                                             | Q5, ADR 043  |
| 2026-12-06 | 모듈 SDK v7: 항목 제공자와 `ctx.resources`/`ctx.aiPolicy`/`ctx.onNotificationAction`.                                                       | ADR 044      |
| 2026-12-06 | AI 액션과 AI 금지 폴더는 gateway 코어, 금지 판단은 `aiPolicy.check()` 한 함수.                                                              | ADR 045      |
| 2026-12-07 | 버전 저장소는 파일 단위 SHA-256 + zstd(node:zlib), diff는 자체 줄 diff를 재사용한다.                                                        | R22, ADR 046 |
| 2026-12-07 | 모듈 SDK v8: `ctx.versions`(쓰기 전/후 스냅샷, 이동, 외부 변경). 저장소는 코어.                                                             | ADR 047      |
| 2026-12-07 | 공유 링크는 코어 공개 경로 `/s/:token`, 생성은 재인증 세션만, 공유 경로는 인터넷 기본.                                                      | Q7, ADR 048  |
| 2026-12-07 | 모듈 SDK v10: `app.mobile`, `shareTargets` + 서버 `shareHandlers` + 웹 `shareOptions`.                                                      | ADR 052      |
| 2026-12-07 | 공유 POST는 Service Worker가 IndexedDB에 보관, 저장은 로그인한 `/share`에서만.                                                              | Q8, ADR 053  |
| 2026-12-07 | `/api/capture`는 범위 `capture` 고정 API 토큰, 전용 허용 대역(기본 사설망), 에이전트 없음.                                                  | Q8, ADR 053  |
| 2026-12-08 | 전체 백업은 restic 0.20.0 컨테이너(UID 1000, 대상 볼륨 읽기 전용), 백업 암호 하나, 저장 위치 S3 호환 우선.                                  | Q6, ADR 054  |
| 2026-12-08 | 단일 아카이브는 평문 매니페스트 + 스냅샷 하나만 든 restic 저장소 tar (자체 암호화 없음).                                                    | ADR 054      |
| 2026-12-08 | 전체 복원은 웹(유지보수 모드, 복원 전 자동 백업) 또는 CLI. 설치별 내부 토큰은 유지한다.                                                     | ADR 054      |
| 2026-12-08 | 업그레이드/롤백은 호스트 스크립트만, 이미지는 GHCR semver 고정, DB는 마이그레이션 전 덤프.                                                  | ADR 055      |
| 2026-12-09 | 자동화 웹훅 보내기는 재인증으로 등록한 대상만, 대상 ID 고정이라 알림처럼 자동 실행, 대상별 사설망 허용.                                     | ADR 056      |
| 2026-12-09 | 에이전트가 자동화 규칙과 알림 설정을 승인 후 바꾼다. 오염된 대화/자동화 실행에서는 불가.                                                    | ADR 057      |
| 2026-12-09 | 오염됐다고 거부하지 않고 승인으로 묻는다. 낮춘 MCP 도구는 오염 후 승인(read는 대화 단위 자동 승인), `web_fetch`는 자동.                     | ADR 058      |
| 2026-12-09 | gateway 호스트 포트는 기본 `127.0.0.1`에만 연다(`HTTP_BIND`). 직접 접속/다른 호스트 프록시는 `0.0.0.0`이나 LAN IP로 바꾼다.                 | ADR 011      |
| 2026-12-10 | 에이전트 승인 요청(`agent.approval`)과 MCP 도구 변경(`agent.mcp_changed`) 기본 채널은 `auto`: 활성 탭이 있으면 토스트만, 없으면 Push.       | ADR 011      |
| 2026-12-10 | 터미널은 root 대신 홈 설치를 쓴다. mise/pixi/cargo/go 경로를 이미지 PATH에 넣어 재시작 뒤에도, 모든 실행 경로에서 보이게 한다.              | ADR 059      |
| 2026-12-10 | 터미널 `/tmp` tmpfs는 `exec`(nosuid/nodev 유지): Bun 단일 바이너리(OpenCode)가 내장 .so를 /tmp에서 불러온다.                                | ADR 060      |
| 2026-12-10 | 에이전트 웹 검색 `web_search`: SearXNG(기본, 직접 운영) 또는 Exa(API 키 필수). 사용자가 고르고 자동 대체 없음.                              | ADR 061      |
| 2026-12-10 | 에이전트 파일 도구 추가: 텍스트 `write_file`/`edit_file`(etag, diff), `create_folder`, `move_file`(덮어쓰기 없음), `delete_file`(휴지통만). | ADR 062      |
| 2026-12-11 | 에이전트 10분 자동 승인: 대화 하나, 모든 위험도(대기 중 요청 포함). 켤 때 확인 창 + 본인 확인, 자동화 run과 사용자 입력 도구는 제외.        | ADR 063      |
