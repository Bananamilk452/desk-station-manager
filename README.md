# Desk Station

한 사람이 집 서버에서 Docker Compose로 운영하는 **셀프 호스팅 웹 데스크톱**이다. 파일, 메모, 메일, 캘린더, 연락처, 할 일, AI 에이전트와 자동화, 터미널, 폰 연결, 알림, 통합 검색을 하나의 창 관리자 UI에서 쓴다. 폰에서는 모바일 셸과 PWA로 쓴다.

- **단일 사용자, 자체 호스팅**: 외부 SaaS 없이 내 서버에서 돈다. 공개 포트는 웹 패널(gateway)과 SMB뿐이다.
- **헤드리스 우선**: Postgres, Radicale, Meilisearch, restic 같은 오픈소스 백엔드를 쓰고, UI는 직접 만들었다.
- **모듈 구조**: 모든 앱은 매니페스트(앱, 설정, 알림, 검색 소스, 에이전트 도구, 위젯, 공유 타깃)를 가진 모듈이다.
- **에이전트는 승인 아래에서**: LLM 호출은 AI SDK(`packages/llm`) 하나로만 한다. 쓰기/외부 동작은 승인과 재인증을 거친다.
- **데이터 보호**: 파일/메모 버전 기록, restic 암호화 전체 백업, 업그레이드 전 자동 백업과 마이그레이션 전 DB 덤프.

![대시보드](docs/screenshots/phase-12/01-dashboard.png)

## 스크린샷

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/phase-5/02-unified-search-korean.png" alt="스포트라이트 통합 검색"><br><sub>스포트라이트: 파일, 메모, 메일, 일정, 연락처 통합 검색</sub></td>
    <td width="50%"><img src="docs/screenshots/phase-6/04-approval-card-write.png" alt="에이전트 승인 카드"><br><sub>AI 에이전트: 쓰기 동작은 diff를 보고 승인한다</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/phase-4/01-unified-inbox.png" alt="메일 통합 받은편지함"><br><sub>메일: 여러 계정의 통합 받은편지함</sub></td>
    <td><img src="docs/screenshots/phase-3/17-calendar-outlook.png" alt="캘린더"><br><sub>캘린더: 로컬, Google, Outlook을 한 화면에</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/phase-2/02-files-column-view.png" alt="파일 관리자"><br><sub>파일 관리자: SMB 네트워크 드라이브와 같은 볼륨</sub></td>
    <td align="center"><img src="docs/screenshots/phase-13/01-mobile-home.png" alt="모바일 셸" height="420"><br><sub>모바일 셸 (PWA)</sub></td>
  </tr>
</table>

더 많은 화면: [`docs/screenshots/`](docs/screenshots)

## 주요 기능

| 영역      | 내용                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------- |
| 셸        | 창 관리자, 런처, 스포트라이트(자연어 일정 포함), 대시보드 위젯, 모바일 셸, PWA 설치/공유 타깃           |
| 파일·메모 | 파일 관리자(SMB 공유와 같은 볼륨), Markdown 메모, 버전 기록, 공유 링크                                  |
| 메일·일정 | Gmail/Outlook/IMAP 양방향 동기화, CalDAV/Google/Outlook 캘린더, 연락처, 폰 DAV 동기화                   |
| AI        | 에이전트(메일/일정/문서 도구, Office·PDF 생성, 스킬, MCP, 장기 메모리), AI 액션, 자동화 규칙과 드라이런 |
| 기타      | 할 일(칸반), 터미널, 모니터, KDE Connect 폰 연결, 알림(토스트 + Web Push), 빠른 메모(iOS 단축어)        |
| 운영      | 설치 마법사, 패스워드 + 패스키, 감사 로그, 전체 백업/복원, 업그레이드/롤백                              |

설계와 결정 기록: [`SPEC.md`](SPEC.md), [`docs/adr/`](docs/adr), [`docs/decisions.md`](docs/decisions.md). 단계별 정리: `docs/phase-*.md`.

## 배포

> **코딩 에이전트로 설치하기**: 서버에서 Claude Code, OpenCode 같은 에이전트에게 "[`docs/agent-install.md`](docs/agent-install.md)를 읽고 이 서버에 Desk Station을 설치해 줘"라고 시키면 된다. 에이전트가 필요한 것을 먼저 묻고, 사전 점검, `.env` 작성, 기동, 동작 확인까지 한 뒤 설치 마법사 토큰을 넘겨 준다.

### 준비

- Linux 서버(amd64 또는 arm64), Docker Engine + Compose v2
- 공개 주소(도메인 + HTTPS 권장). 패스키, Web Push, OAuth가 이 주소에 묶인다
- RAM: 기본 약 2GB. 에이전트 장기 메모리(`memory` 프로필)를 켜면 약 2.2GB 더 필요하다

### 설치

이미지는 GHCR에 버전별로 게시된다(`ghcr.io/bananamilk452/desk-station-<서비스>:<버전>`, `latest` 태그는 없다).

```sh
git clone https://github.com/Bananamilk452/desk-station-manager.git desk-station
cd desk-station/infra
cp .env.example .env
```

`.env`에서 최소한 다음을 채운다.

```sh
DESK_IMAGE_PREFIX=ghcr.io/bananamilk452/desk-station
DESK_VERSION=0.20.0                 # 이 버전으로 모든 이미지를 고정한다
HTTP_PORT=8080
HTTP_BIND=127.0.0.1                 # 프록시 없이 http://<서버 IP>:8080으로 직접 접속하면 0.0.0.0
PUBLIC_ORIGIN=https://desk.example.com
# 선택: COMPOSE_PROFILES=memory,phone,websearch  (장기 메모리, 폰 연결, 웹 검색 SearXNG)
# 선택: Caddy 자동 HTTPS → docker compose --profile caddy (docs/install.md)
```

```sh
docker compose pull
docker compose up -d
docker compose logs gateway | grep "설정 토큰"   # 설치 마법사의 1회용 토큰
```

브라우저로 `PUBLIC_ORIGIN`에 들어가 설치 마법사를 끝낸다(패스워드, 패스키, 복구 코드). 다른 서버의 백업으로 시작하려면 설정 토큰 다음 화면에서 **백업에서 복원**을 고른다.

설치 직후 할 일:

1. **백업**: 백업 앱에서 백업 암호(서버 밖에 따로 보관)와 저장소(S3 호환, SFTP, 로컬 디스크, restic REST)를 등록하고 "지금 백업"을 한 번 돌린다. 기본 일정은 매일 03:30이다.
2. **마스터 키**: `config` 볼륨의 `master.key`가 시크릿 암호화 키다. 백업에 함께 들어가지만, `MASTER_KEY` 환경변수로 줬다면 따로 보관해야 한다.
3. SMB(445)는 인터넷에 열지 않는다. 내부망이나 VPN에서만 쓴다.

자세한 내용(SMB, 외부 계정, 에이전트, 폰 연결, PWA): [`docs/install.md`](docs/install.md)

### 이 레포에서 직접 빌드

`.env`의 `DESK_IMAGE_PREFIX`와 `DESK_VERSION`을 비우면 `desk-station-*:local` 이미지를 이 레포에서 빌드한다.

```sh
cd infra
docker compose build
docker compose up -d
```

## 업그레이드

서버의 레포 폴더에서 실행한다. 웹에서는 업그레이드할 수 없다(컨테이너에 Docker 쓰기 권한을 주지 않는다, [ADR 055](docs/adr/055-upgrade-rollback.md)).

```sh
git pull                        # 스크립트와 compose를 새 버전에 맞춘다
./scripts/upgrade.sh 0.15.0
```

스크립트가 하는 일:

1. 켜진 백업 저장소 전부에 전체 백업을 한다(`--skip-backup`으로 건너뛸 수 있다)
2. 지금 돌고 있는 이미지 ID와 다이제스트를 `infra/.upgrade/`에 기록한다
3. `.env`의 `DESK_VERSION`을 바꾸고 새 이미지를 받아 다시 시작한다
4. gateway는 적용할 마이그레이션이 있으면 먼저 DB 덤프(`pre-migrate-<이전>-<다음>.dump`)를 만든다. 덤프가 실패하면 마이그레이션하지 않는다
5. 헬스 체크: 새 버전이 30초 동안 정상이어야 성공이다
6. 실패하면 자동으로 되돌린다: 이전 이미지 + 마이그레이션 전 덤프 복원 → 이전 버전으로 다시 시작

결과는 알림과 감사 로그, 백업 앱의 업그레이드 탭에 남는다. 같은 탭에서 새 버전 확인(기본 꺼짐)을 켜면 릴리스 노트를 볼 수 있다.

### 0.17 이하에서 올릴 때: `HTTP_BIND`

0.17 다음 버전부터 gateway 포트는 기본으로 `127.0.0.1`에만 열린다(`HTTP_BIND`). 같은 compose의 Caddy나 이 서버의 리버스 프록시를 쓰면 바꿀 것이 없다. 프록시 없이 `http://<서버 IP>:8080`으로 접속하거나 다른 호스트의 프록시를 쓰고 있었다면, 업그레이드 전에 `infra/.env`에 `HTTP_BIND=0.0.0.0`(또는 LAN IP)을 넣는다.

### 0.13 이하에서 0.14로 처음 올릴 때

이전 버전의 `.env`에는 `DESK_VERSION`이 없어서 스크립트를 쓸 수 없다. 한 번만 손으로 올린다.

1. 먼저 볼륨을 직접 백업한다. 특히 `pg-data`와 `config`(마스터 키)가 중요하다. 백업 기능은 0.14부터 생긴다.
2. `git pull` 뒤 `infra/.env`에 `DESK_IMAGE_PREFIX=ghcr.io/bananamilk452/desk-station`, `DESK_VERSION=0.20.0`을 넣는다.
3. `docker compose pull && docker compose up -d`. 새 서비스 `backup`과 새 볼륨이 함께 생긴다.
4. 백업 앱에서 백업 암호와 저장소를 등록하고 "지금 백업"을 돌린다.

그다음부터는 `./scripts/upgrade.sh`를 쓴다.

## 백업과 복원

- 일부 복원: 백업 앱 → 스냅샷 → 파일/폴더를 골라 `/Restored/<날짜>/`나 원래 위치로 꺼낸다(덮어쓰지 않는다)
- 전체 복원: 같은 화면의 "전체 복원"(유지보수 모드, 복원 전 자동 백업) 또는 서버를 멈추고 CLI로
- 새 서버로 옮기기: 아카이브를 내보낸 뒤 새 서버의 설치 마법사에서 "백업에서 복원"

절차, 저장소별 설정 예, 복구 테스트: [`docs/backup.md`](docs/backup.md)

## 개발

```sh
pnpm install                     # pnpm 12, Node 24.12+
cd infra && docker compose -f compose.yaml -f compose.dev.yaml up --watch   # 웹 :5173, API :8080
```

| 명령                                                 | 내용                                                   |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `pnpm typecheck` / `pnpm lint` / `pnpm format:check` | 타입 검사, oxlint(경고도 실패), oxfmt                  |
| `pnpm test`                                          | Vitest. `TEST_DATABASE_URL`이 있으면 DB 통합 테스트도  |
| `pnpm test:e2e`                                      | Playwright (실행 중인 스택 대상, `compose.e2e.yaml`)   |
| `bash scripts/recovery-test.sh`                      | 빈 서버에 아카이브로 복원 → 로그인 → 데이터 확인       |
| `bash scripts/upgrade-rollback-test.sh`              | 고장 난 업그레이드가 이전 이미지와 덤프로 되돌아가는지 |

구조와 코딩 규칙: [`AGENTS.md`](AGENTS.md). 릴리스는 `v<semver>` 태그를 밀면 `.github/workflows/release.yml`이 이미지를 게시한다(태그와 `apps/gateway/package.json` 버전이 같아야 한다).

```
apps/gateway   Hono API 서버       apps/web    React 셸 (Vite)
packages/*     shared, db, module-sdk, llm, ui, search, memory
modules/*      기능 모듈           services/*  별도 컨테이너 (backup, docrunner, terminal, kdeconnect, radicale, samba)
infra/         compose, .env.example          scripts/   업그레이드와 복구 테스트
```
