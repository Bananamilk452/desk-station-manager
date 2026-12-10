# 설치

코딩 에이전트에게 설치를 맡기려면 [agent-install.md](agent-install.md)를 읽게 한다.

## 준비

- Docker Engine + Compose v2
- 공개 주소(HTTPS 권장). 패스키, Web Push, OAuth가 이 주소에 묶인다 (ADR 011).

## 실행

레포(또는 릴리스의 `infra/`와 `scripts/` 폴더)를 서버에 받는다. 이미지는 GHCR에 버전별로 게시된다(ADR 055).

```sh
cd infra
cp .env.example .env   # HTTP_PORT, PUBLIC_ORIGIN, DESK_VERSION 정도만 채운다
docker compose pull
docker compose up -d
docker compose logs gateway | grep "설정 토큰"   # 설치 마법사 토큰
```

- `.env`의 `DESK_IMAGE_PREFIX=ghcr.io/bananamilk452/desk-station`과 `DESK_VERSION=<semver>`가 모든 이미지를 그 버전으로 고정한다(`latest`는 없다). 둘 다 지우면 이 레포에서 `desk-station-*:local`을 빌드한다(`docker compose build`).
- 이미지는 linux/amd64, linux/arm64로 게시한다.

브라우저로 `PUBLIC_ORIGIN`에 접속해 설치 마법사를 끝낸다. 다른 서버의 백업으로 시작하려면 설정 토큰 다음 화면에서 **백업에서 복원**을 고른다([backup.md](backup.md#새-서버로-옮기기)).

공개 포트는 다음뿐이다.

| 서비스              | 포트                    | 용도                         |
| ------------------- | ----------------------- | ---------------------------- |
| gateway             | `HTTP_PORT` (기본 8080) | 웹 패널 (기본 127.0.0.1에만) |
| samba               | `SMB_PORT` (기본 445)   | 네트워크 드라이브 (SMB)      |
| caddy (선택 프로필) | 80, 443                 | 자동 HTTPS                   |

gateway 포트는 기본으로 호스트 루프백(`HTTP_BIND=127.0.0.1`)에만 열린다. 같은 compose의 Caddy는 Docker 네트워크로, 이 서버의 리버스 프록시는 `127.0.0.1:<HTTP_PORT>`로 닿는다. 프록시 없이 다른 기기에서 직접 접속하거나 다른 호스트의 프록시를 쓰면 `.env`에 `HTTP_BIND=0.0.0.0`(또는 LAN IP)을 넣는다. 이때 `TRUST_PROXY=true`라면 포트로 직접 들어와 `X-Forwarded-*` 헤더를 위조할 수 있으니 방화벽으로 프록시 외의 접근을 막는다.

## 네트워크 드라이브 (SMB)

> ⚠️ **SMB(445 포트)를 인터넷에 열지 마세요.** 공유기 포트 포워딩, 클라우드 보안 그룹, `0.0.0.0` 공개 VPS에서 445를 외부에 노출하면 무차별 대입과 SMB 취약점 공격의 대상이 됩니다. 내부망이나 VPN(Tailscale, WireGuard)에서만 쓰세요. VPS라면 방화벽으로 445를 막고 VPN을 거쳐 접속하세요.

1. 웹에서 **설정 → 네트워크 드라이브**를 열고 SMB 전용 사용자 이름/비밀번호(12자 이상)를 정한다. 웹 로그인과 별개의 계정이고, 바꿀 때 본인 확인을 다시 한다.
2. 몇 초 뒤 접속한다.
   - Windows 탐색기: `\\<서버 주소>\files`
   - macOS Finder → 서버에 연결: `smb://<서버 주소>/files`
   - Linux: `mount -t cifs //<서버 주소>/files /mnt/desk -o username=<SMB 사용자>,uid=$(id -u)`
3. 웹 파일 관리자와 같은 파일이다. SMB에서 바꾼 파일은 웹에 바로 반영된다(변경 감지). 휴지통(`.desk`)은 SMB에서 보이지 않는다.

호스트가 이미 445를 쓰는 경우(Windows의 Docker Desktop, macOS 파일 공유)에는 `.env`의 `SMB_PORT`를 바꾸고, 설정 → 앱 설정 → 파일의 "SMB 포트"를 같은 값으로 맞춘다. Windows 탐색기는 445 이외 포트를 열 수 없으므로 macOS/Linux 클라이언트나 VPN 쪽 포트 포워딩을 쓴다.

파일 소유자는 UID/GID 1000(gateway의 `node` 사용자)이다. samba는 모든 파일을 같은 사용자로 만든다(`PUID`, `PGID`).

## 연결된 계정, 캘린더, 연락처

- 외부 계정(Google, Microsoft, IMAP/SMTP, CalDAV/CardDAV, Mailgun) 연결: [accounts.md](accounts.md). Google/Microsoft는 HTTPS 공개 주소가 필요하다.
- 폰(DAVx⁵ 등)과 캘린더·연락처 동기화: [dav.md](dav.md). 내장 Radicale은 포트를 공개하지 않고, gateway의 `/dav`가 앱 비밀번호로만 받는다.

## 에이전트 (6단계)

- LLM: 설치 후 "LLM 설정" 앱에서 provider를 연결하고 용도별 기본 모델(에이전트, 빠른 작업, 요약, 메모리)을 고른다. 키는 암호화해 저장한다. 월 예산과 자동 차단을 설정할 수 있다.
- 문서 실행기(docrunner): 기본으로 뜬다(이미지 약 1.1GB, 외부 통신 없는 `docs` 네트워크, 파일 볼륨 읽기 전용). Office/PDF 도구와 메모 내보내기가 이것을 쓴다.
- 장기 메모리(Hindsight): RAM을 약 2.2GB 더 쓰므로 선택이다. `.env`에 `COMPOSE_PROFILES=memory`를 넣고 띄운다.
  처음 한 번 `hindsight-models`가 인터넷에서 다국어 임베딩/리랭커 모델(약 250MB)을 받는다. Hindsight 본체는 인터넷이 없는 `memory` 네트워크에서 돈다.
  메모리의 LLM 호출은 gateway 내부 프록시를 거쳐 "메모리" 용도 모델로 실행되고 비용에 잡힌다.
- 웹 검색(ADR 061): 기본은 꺼져 있다. 설정 → 앱 설정 → 에이전트의 "웹 검색"에서 고른다.
  - `searxng`: 직접 운영 메타검색. `.env`의 `COMPOSE_PROFILES`에 `websearch`를 넣고 띄운다. 포트를 공개하지 않고 gateway만 닿는다. 검색어는 원본 엔진(Google 등)으로 나간다.
    Wikipedia/Wikidata/OpenStreetMap 엔진은 운영자 연락처가 필요하다. `.env`에 `SEARXNG_CONTACT_URL=mailto:<주소>`를 넣으면 켜진다.
  - `exa`: Exa API. "Exa API 키"를 넣는다(암호화 저장). Starter 플랜은 매월 $10 무료 크레딧이 있다. 프로필은 필요 없다.

## 터미널, 모니터 (7단계)

- 터미널(`terminal` 서비스, ADR 038): 사용자의 작업 환경 컨테이너다. git, node, python 등이 있고 홈(`/home/desk`, `terminal-home` 볼륨)에 `npm -g`/`pip --user`로 도구(OpenCode 등)를 설치하면 남는다.
  root 권한이 없고 루트 파일시스템은 읽기 전용이다. 열 때마다 본인 확인을 하고, 유휴 시간(기본 30분)이 지나면 닫힌다(설정 → 앱 설정 → 터미널).
  - apt 대신 홈에 설치하는 도구를 쓴다(ADR 059). 아래 경로는 PATH에 미리 들어 있어 컨테이너를 다시 띄워도, 이미지를 올려도 남는다.
    `~/.local/bin`(npm -g, pip --user, uv tool, 단일 바이너리), `~/.local/share/mise/shims`(mise), `~/.pixi/bin`(pixi global), `~/.cargo/bin`, `~/go/bin`.
    예: `curl https://mise.run | sh` 후 `mise use -g go@latest`, `curl -fsSL https://pixi.sh/install.sh | bash` 후 `pixi global install ffmpeg`.
  - `/tmp`는 메모리(tmpfs, 1GB, 실행 허용)라 재시작하면 지워진다. 캐시는 `~/.cache`에 두면 백업에서 빠진다.
  - 시스템 패키지가 꼭 필요하면 이미지를 확장해 `.env`의 `TERMINAL_IMAGE`로 지정한다(`FROM desk-station-terminal:local` + `USER root` + `apt-get install` + `USER desk`).
  - 파일 볼륨을 터미널에서 쓰려면 `docker compose -f compose.yaml -f compose.terminal-files.yaml up -d` (`/home/desk/files`). 터미널에서 지운 파일은 휴지통을 거치지 않는다.
  - 호스트 셸이나 Docker에는 닿지 않는다(Docker 소켓·호스트 경로 미마운트).
  - 에이전트의 `terminal_run`, 스킬 `scripts/` 실행, stdio MCP 서버도 이 컨테이너에서 돈다(모두 승인 + 본인 확인).
- 모니터(`docker-proxy` 서비스, ADR 039): Docker 소켓은 읽기 전용 docker-socket-proxy(GET만)에만 마운트한다. rootless Docker면 `.env`의 `DOCKER_SOCKET`을 바꾼다.
  컨테이너 로그를 보려면 본인 확인이 필요하고, 등록된 시크릿 값은 가려진다.

## 폰 연결 (8단계)

KDE Connect로 폰 알림·배터리·파일·클립보드·연락처를 주고받는다(ADR 040). Tailscale은 **이 기능 전용**이고 웹 패널/SMB 공개에는 쓰지 않는다.

1. Tailscale 관리 콘솔에서 인증 키(재사용 불가, 태그 권장)를 만든다. `.env`에 `COMPOSE_PROFILES=phone`(메모리도 쓰면 `memory,phone`)과 `TS_AUTHKEY=...`를 넣고 `docker compose up -d`. **인증 키 사용을 권장한다.**
   - `tailscale` 사이드카는 커널 TUN 모드라 호스트에 `/dev/net/tun`이 있어야 하고 `NET_ADMIN` 권한을 쓴다.
   - 로그인 상태(노드 키)는 `ts-state` 볼륨에 남으므로 인증이 끝나면 `.env`의 `TS_AUTHKEY`는 지워도 된다. 관리 콘솔에서 이 노드의 **key expiry를 끄지 않으면** 만료될 때 다시 로그인해야 한다.
   - Tailscale ACL로 이 노드에는 폰만 1714~1764(TCP/UDP)로 닿게 하는 것을 권장한다.
   - 인증 키 없이(대화형 로그인) 쓰려면 `TS_AUTHKEY`를 비우고 띄운 뒤 `docker compose logs tailscale`에 나온 로그인 URL로 인증한다. URL은 `TS_BOOT_TIMEOUT`(기본 30분) 동안만 유효하다. 그 안에 인증하지 않으면 컨테이너가 다시 시작되고 **URL이 바뀌므로** 로그에서 새 URL을 다시 찾는다. 더 오래 기다려야 하면 `.env`에 `TS_BOOT_TIMEOUT=2h`처럼 늘린다(tailscale 기본값 60초로는 인증 전에 URL이 무효가 되어 60초마다 재시작이 반복된다, 이슈 #15).
2. 폰에 Tailscale과 KDE Connect 앱을 설치하고 같은 tailnet에 로그인한다.
3. 웹의 **폰 연결** 앱에서 폰의 tailnet IP(100.x.y.z)를 추가한다(본인 확인). tailnet/사설망 IP만 받는다. 브로드캐스트 탐색이 안 되므로 IP를 직접 적는다.
4. 폰이 보이면 페어링을 요청하거나 폰에서 요청한 것을 수락한다(본인 확인). 양쪽 화면의 **확인 코드(8자리)가 같은지** 보고 수락한다.

- 폰 알림은 알림 센터의 "폰 알림"(`kdeconnect.phone`)으로 함께 뜬다(설정 → 앱 설정 → 폰 연결에서 끌 수 있다).
- 폰에서 공유한 파일은 `/폰에서 받은 파일`(설정에서 변경)로 옮겨진다. 폰으로는 파일 볼륨의 파일만 보낼 수 있다(에이전트 `send_phone_file`은 승인 + 본인 확인).
- 연락처는 폰 연결 앱 → 연락처 → "연락처 가져오기"로 연락처 앱 가져오기 화면(중복 감지, 병합 미리보기)에서 반영한다.
- 문자: 폰 연결 앱 → 문자 탭에서 대화를 보고 답장한다. 새 번호로 보낼 때는 확인 창을 거치고, 감사 로그에는 받는 사람과 길이만 남는다(본문 없음). 끄려면 설정 → 앱 설정 → 폰 연결 → 문자 (ADR 041).
- 원격 명령, 원격 입력, SFTP 등의 플러그인은 이미지에서 지워서 쓰지 않는다. 원격 입력은 후속이다.

kdeconnect는 tailscale 컨테이너의 네트워크를 같이 쓰므로 tailscale이 다시 시작되면 새 네트워크에 다시 붙어야 한다. `docker compose`로 tailscale을 다시 만들면 kdeconnect도 함께 다시 시작되고(`depends_on.restart`), tailscale 컨테이너가 스스로 재시작된 경우에는 kdeconnect 브리지가 네트워크가 사라진 것을 감지해 약 30초 뒤 스스로 재시작한다. 폰 연결 앱이나 모니터에 `ECONNREFUSED`가 계속 보이면 직접 다시 만든다.

```sh
docker compose up -d --force-recreate kdeconnect
```

## 앱으로 설치 (9단계)

HTTPS 공개 주소(또는 그 컴퓨터의 `localhost`)로 접속하면 PWA로 설치할 수 있다(ADR 042). 평문 HTTP LAN 주소에서는 Service Worker가 등록되지 않아 설치/오프라인/Push가 모두 꺼진다.

- Chrome/Edge(데스크톱, Android): 설정 → 일반 → "앱으로 설치"의 버튼, 또는 주소창의 설치 아이콘.
- iPhone/iPad: Safari 공유 버튼 → **홈 화면에 추가**. iOS에서 Push 알림은 이렇게 설치한 앱에서만 온다(ADR 011).
- 설치한 앱은 연결이 끊겨도 화면이 열리고("오프라인입니다"), 연결되면 바로 돌아온다. 메일/노트 같은 데이터는 오프라인에서 보이지 않는다.
- 새 버전을 배포하면 열린 화면에 "새 버전이 있습니다" 안내가 뜬다. 눌러서 새로고침하면 바뀐다.
- 리버스 프록시를 쓰면 `/sw.js`, `/index.html`, `/manifest.webmanifest`를 프록시가 길게 캐시하지 않게 한다(gateway는 `no-cache`로 보낸다). gateway가 미리 압축한 `.br`/`.gz`를 보내므로 프록시 압축은 없어도 된다.

## 백업

웹의 **백업** 앱에서 저장소(S3 호환 클라우드, NAS SFTP, 별도 디스크, restic REST)와 백업 암호를 정하면 매일 새벽 전체 백업이 돈다. 자세한 내용, 복원, 복구 테스트: [backup.md](backup.md).

## 업그레이드

서버의 레포 폴더에서 실행한다(웹에서는 업그레이드할 수 없다: 컨테이너에 Docker 쓰기 권한을 주지 않는다, ADR 055).

```sh
./scripts/upgrade.sh 0.15.0
```

1. 켜진 저장소 전부에 전체 백업(`--skip-backup`으로 건너뜀, 저장소가 없을 때만 권장)
2. 지금 돌고 있는 이미지 ID/다이제스트 기록(`infra/.upgrade/<시각>-<이전>-<다음>/`)
3. `.env`의 `DESK_VERSION` 변경 → `docker compose pull` → `up -d`
4. gateway는 적용할 마이그레이션이 있으면 먼저 `pre-migrate-<이전>-<다음>.dump`(`db-dumps` 볼륨)를 만든다. 덤프가 실패하면 마이그레이션하지 않고 멈춘다.
5. 헬스 체크: `/api/health`가 새 버전으로 30초 동안 정상이어야 한다(`--health-timeout`, `--stable`).
6. 실패하면 자동 롤백: gateway 정지 → `.env`와 이미지 되돌림 → 마이그레이션 전 덤프 복원(`pnpm cli db-restore`) → 이전 버전으로 다시 시작.

결과는 알림(업그레이드)과 감사 로그(`system.upgrade`), 백업 앱 > 업그레이드 탭의 기록에 남는다. 새 버전 확인은 같은 탭에서 켤 수 있다(기본 꺼짐, 하루 한 번 GitHub 릴리스 조회).

덤프를 손으로 되돌릴 때:

```sh
cd infra
docker compose stop gateway
docker compose run --rm --no-deps gateway node apps/gateway/src/cli/index.ts db-dumps
docker compose run --rm --no-deps gateway node apps/gateway/src/cli/index.ts db-restore pre-migrate-0.14.0-0.15.0.dump
# .env의 DESK_VERSION을 이전 버전으로 되돌린 뒤
docker compose up -d
```
