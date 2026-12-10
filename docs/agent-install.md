# 에이전트용 설치 가이드

이 문서는 서버 셸에서 도는 **코딩 에이전트**(Claude Code, OpenCode, Codex 등)가 Desk Station을 처음부터 끝까지 설치하기 위한 절차다. 사람용 설명은 [install.md](install.md)에 있다.

사용자는 에이전트에게 이렇게 시키면 된다.

> `https://github.com/Bananamilk452/desk-station-manager` 의 `docs/agent-install.md`를 읽고 이 서버에 Desk Station을 설치해 줘.

에이전트는 아래 순서를 **위에서부터 하나씩** 따른다. 각 단계의 "확인" 조건을 만족하지 못하면 다음 단계로 넘어가지 말고 [8. 문제 해결](#8-문제-해결)을 본 뒤, 그래도 안 되면 멈추고 사용자에게 묻는다.

## 0. 지켜야 할 규칙

1. **질문 먼저.** [1단계](#1-사용자에게-물을-것)의 답을 받기 전에는 서버를 바꾸지 않는다. 답이 없는 항목은 표의 기본값을 쓰겠다고 말하고 동의를 받는다.
2. **시크릿을 출력하지 않는다.** `POSTGRES_PASSWORD`, `MASTER_KEY`, `TS_AUTHKEY`, `CF_API_TOKEN`, `MEILI_MASTER_KEY`, `config` 볼륨의 `master.key` 값을 화면, 로그, 커밋, 보고에 쓰지 않는다. 키 이름만 말한다. 예외는 설치 마법사의 **설정 토큰** 하나뿐이고, 그것도 [7단계](#7-사용자에게-넘기기)에서 사용자에게 한 번만 알려 준다.
3. **되돌리기 어려운 동작은 묻고 한다.** 다음은 사용자의 명시적인 허락 없이 하지 않는다.
   - `docker compose down -v`, `docker volume rm`, 기존 설치 폴더 삭제
   - 기존 `infra/.env` 덮어쓰기 (바꾸기 전에 항상 `.env.bak-<시각>`으로 복사)
   - 방화벽(ufw, firewalld, 클라우드 보안 그룹), 공유기 포트 포워딩 변경
   - `sudo`가 필요한 명령, Docker 설치, 시스템 패키지 설치
4. **SMB(445)를 인터넷에 열지 않는다.** 내부망/VPN 전용이다.
5. **이미지 버전은 고정한다.** `latest` 태그는 없다. `DESK_VERSION`에는 정확한 semver(예: `0.21.0`)를 쓴다.
6. **설치 마법사는 사용자가 한다.** 패스워드, 패스키, 복구 코드는 사용자가 브라우저에서 정한다. 에이전트가 브라우저 자동화로 대신 끝내지 않는다.
7. `POSTGRES_PASSWORD`는 **최초 기동 전에** 정하고 그 뒤로 바꾸지 않는다(이미 만들어진 DB의 비밀번호는 바뀌지 않는다).

## 1. 사용자에게 물을 것

한 번에 묻고, 답을 표로 정리해 다시 보여 준 뒤 진행한다.

| 항목             | 질문                                                    | 기본값                     |
| ---------------- | ------------------------------------------------------- | -------------------------- |
| 설치 경로        | 레포를 어디에 받을까요?                                 | `~/desk-station`           |
| 버전             | 어떤 버전을 설치할까요?                                 | 레포의 최신 `v*` 태그      |
| 접속 방식        | 아래 A~E 중 무엇인가요?                                 | (반드시 물어본다)          |
| 도메인           | (A, B, D) 접속할 도메인은?                              | 없음                       |
| 웹 포트          | gateway를 열 호스트 포트는?                             | `8080`                     |
| 장기 메모리      | 에이전트 장기 메모리를 켤까요? (RAM 약 2.2GB 추가)      | 끔                         |
| 폰 연결          | KDE Connect 폰 연결을 켤까요? (Tailscale 인증 키 필요)  | 끔                         |
| SMB              | 네트워크 드라이브를 쓸까요? 호스트가 이미 445를 쓰나요? | 씀, `445`                  |
| 로컬 백업 디스크 | 백업을 저장할 별도 디스크 경로가 있나요?                | 없음 (`backup-local` 볼륨) |
| 시간대           | 서버 시간대는?                                          | `Asia/Seoul`               |

접속 방식:

| 방식 | 설명                                                                      | 필요한 것                                    |
| ---- | ------------------------------------------------------------------------- | -------------------------------------------- |
| A    | 공개 도메인 + 내장 Caddy가 Let's Encrypt로 자동 HTTPS                     | 도메인 A/AAAA 레코드가 이 서버, 80/443 공개  |
| B    | 내부망 전용 + 공인 도메인, Caddy가 DNS-01(Cloudflare)로 인증서 발급       | Cloudflare 관리 도메인, API 토큰             |
| C    | 도메인 없이 내부망, Caddy 로컬 CA(`tls internal`)                         | 접속 기기마다 루트 인증서 설치               |
| D    | 이미 쓰고 있는 리버스 프록시(nginx, Traefik, Caddy, Cloudflare Tunnel 등) | 프록시 설정 권한                             |
| E    | HTTPS 없이 `http://<서버 IP>:<포트>` (시험용)                             | 없음. 패스키, Web Push, PWA, OAuth가 안 된다 |

E를 고르면 위 제약을 알려 주고 그래도 괜찮은지 한 번 더 확인한다.

## 2. 사전 점검

아래 명령을 돌리고 결과를 요약해 보고한다. "판정"을 만족하지 못하는 항목이 있으면 고칠 방법을 제안하고 허락을 받는다.

```sh
uname -sm
docker version --format '{{.Server.Version}}'
docker compose version
docker info --format '{{.OSType}} {{.Architecture}}'
free -h
df -h .
git --version
curl --version | head -1
```

| 항목        | 판정                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------- |
| OS/아키텍처 | Linux, `x86_64`(amd64) 또는 `aarch64`(arm64). 이미지는 이 둘만 있다                         |
| Docker      | Docker Engine이 돌고 있고, 현재 사용자가 `sudo` 없이 `docker info`를 실행할 수 있다         |
| Compose     | `docker compose`(v2 플러그인). `docker-compose`(v1)는 안 된다                               |
| 메모리      | 사용 가능 2GB 이상. 장기 메모리를 켜면 4.5GB 이상                                           |
| 디스크      | 이미지와 기본 데이터용으로 여유 15GB 이상 (docrunner 이미지만 약 1.1GB). 파일 저장량은 별도 |
| git, curl   | 있다. `scripts/upgrade.sh`가 `bash`, `curl`을 쓴다                                          |

포트 점유 확인(값은 1단계 답에 맞춘다):

```sh
ss -ltnp 2>/dev/null | grep -E ':(8080|445|80|443)\b' || echo "free"
```

- `HTTP_PORT`가 쓰이고 있으면 다른 포트를 제안한다.
- 445가 쓰이고 있으면 `SMB_PORT`를 다른 값(예: `1445`)으로 정한다.
- A/B/C 방식인데 80/443이 쓰이고 있으면 D 방식(기존 프록시 사용)을 제안한다.

방식별 추가 확인:

```sh
# A: 도메인이 이 서버의 공인 IP를 가리키는지
getent hosts <도메인>; curl -fsS https://api.ipify.org; echo
# 폰 연결을 켤 때: TUN 장치
ls -l /dev/net/tun
```

## 3. 코드 받기

```sh
git clone https://github.com/Bananamilk452/desk-station-manager.git <설치 경로>
cd <설치 경로>
git tag --list 'v*' --sort=-v:refname | head -5    # 버전 목록
git checkout v<버전>                                # compose 파일과 이미지 버전을 맞춘다
```

- 설치 경로가 이미 있으면 지우지 말고 멈춘다. `infra/.env`가 있으면 기존 설치이므로 사용자에게 업그레이드([README](../README.md#업그레이드))인지 새 설치인지 묻는다.
- 확인: `git describe --tags`가 `v<버전>`을 출력한다.

## 4. `.env` 작성

```sh
cd infra
cp .env.example .env
chmod 600 .env
```

`.env`를 편집해 다음 값을 정한다. 주석 처리된 줄은 주석을 풀고 값을 넣는다. 같은 키를 두 번 쓰지 않는다.

### 4.1 모든 방식 공통

```sh
HTTP_PORT=8080
HTTP_BIND=127.0.0.1                 # 4.2의 방식별 값을 쓴다
DESK_IMAGE_PREFIX=ghcr.io/bananamilk452/desk-station
DESK_VERSION=<버전>                 # v 없이. 예: 0.21.0
POSTGRES_PASSWORD=<생성한 값>
TZ=Asia/Seoul
```

`POSTGRES_PASSWORD`는 `DATABASE_URL` 안에 그대로 들어가므로 URL 특수문자가 없는 hex로 만든다. 값을 화면에 찍지 말고 파일에 바로 쓴다.

```sh
sed -i "s|^# POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
```

`COMPOSE_PROFILES`는 아래에서 고른 것을 **쉼표로 한 줄에** 모은다(예: `COMPOSE_PROFILES=caddy,memory`). `.env`에 두면 `scripts/upgrade.sh`도 같은 프로필로 다시 띄운다.

| 선택             | 프로필      | 추가 값                                                                |
| ---------------- | ----------- | ---------------------------------------------------------------------- |
| A, B, C 방식     | `caddy`     | 4.2 참고                                                               |
| 장기 메모리      | `memory`    | 없음                                                                   |
| 폰 연결          | `phone`     | `TS_AUTHKEY=tskey-auth-...` (사용자에게 받는다. 화면에 다시 출력 금지) |
| 웹 검색(SearXNG) | `websearch` | 없음. 설치 후 에이전트 설정에서 "searxng"를 고른다                     |

기타:

- 445가 쓰이고 있으면 `SMB_PORT=<포트>`.
- 로컬 백업 디스크가 있으면 `BACKUP_LOCAL_DIR=<경로>`. 그 폴더는 UID 1000이 쓸 수 있어야 한다(`sudo chown 1000:1000 <경로>`, 허락을 받고).

### 4.2 접속 방식별

`HTTP_BIND`는 gateway 포트를 열 호스트 주소다. 방식별로 다음 값을 쓴다.

| 방식                        | `HTTP_BIND`                           | 이유                                                |
| --------------------------- | ------------------------------------- | --------------------------------------------------- |
| A, B, C                     | `127.0.0.1`                           | Caddy는 Docker 네트워크로 gateway에 닿는다          |
| D (프록시가 이 서버에 있음) | `127.0.0.1`                           | 프록시는 `127.0.0.1:<HTTP_PORT>`로 보낸다           |
| D (프록시가 다른 호스트)    | 이 서버의 LAN IP (예: `192.168.0.10`) | 프록시만 닿게 하고, 나머지는 방화벽으로 막는다(4.3) |
| E                           | `0.0.0.0`                             | 다른 기기에서 직접 접속한다                         |

**A. 공개 도메인 + Caddy**

```sh
PUBLIC_ORIGIN=https://<도메인>
TRUST_PROXY=true
DESK_DOMAIN=<도메인>
```

```sh
cp Caddyfile.example Caddyfile    # (A) 블록만 켜져 있으므로 그대로 쓴다
```

**B. 내부망 + DNS-01 (Cloudflare)**

A의 값에 더해:

```sh
CADDY_IMAGE=desk-caddy-dns
CF_API_TOKEN=<사용자에게 받은 토큰>   # 권한: Zone.Zone:Read + Zone.DNS:Edit
```

```sh
cp Caddyfile.example Caddyfile
# Caddyfile에서 (A) 블록을 주석 처리하고 (B) 블록의 주석을 푼다
docker build -t desk-caddy-dns caddy
```

**C. 내부망 + Caddy 로컬 CA**

```sh
PUBLIC_ORIGIN=https://<서버 호스트명 또는 IP>
TRUST_PROXY=true
```

```sh
cp Caddyfile.example Caddyfile
# (A) 블록을 주석 처리하고 (C) 블록의 주석을 푼 뒤, 첫 줄 주소를 실제 호스트명/IP로 바꾼다
```

기동 뒤 사용자에게 루트 인증서 위치를 알려 준다: `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./desk-root.crt`. 접속하는 기기마다 신뢰 저장소에 설치해야 한다.

**D. 기존 리버스 프록시**

```sh
PUBLIC_ORIGIN=https://<도메인>
TRUST_PROXY=true
```

`caddy` 프로필은 켜지 않는다. 프록시는 `http://<HTTP_BIND 주소>:<HTTP_PORT>`로 보내고, 다음을 만족해야 한다. 프록시 설정을 직접 바꿀 권한이 없으면 이 목록을 사용자에게 넘긴다.

- `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`를 넘긴다
- WebSocket 업그레이드를 허용한다(터미널, 실시간 기능)
- 응답 버퍼링을 끈다(SSE 알림 스트림). nginx라면 `proxy_buffering off;`
- 업로드 크기 제한을 충분히 크게 둔다(백업 아카이브 업로드는 최대 `BACKUP_UPLOAD_MAX_GB`)
- `/sw.js`, `/index.html`, `/manifest.webmanifest`를 길게 캐시하지 않는다

**E. HTTP 시험용**

```sh
PUBLIC_ORIGIN=http://<서버 IP>:<HTTP_PORT>
HTTP_BIND=0.0.0.0
```

### 4.3 TRUST_PROXY를 켰을 때

A~D에서는 gateway가 `X-Forwarded-*`를 믿는다. `HTTP_BIND=127.0.0.1`이면 서버 밖에서는 gateway 포트에 닿지 않으므로 추가로 할 일이 없다. D에서 프록시가 다른 호스트라 `HTTP_BIND`를 LAN IP로 열었다면, 같은 망의 다른 기기가 그 포트로 직접 들어와 헤더를 위조할 수 있다. 사용자에게 알리고, 프록시 호스트만 `HTTP_PORT`에 닿게 하는 방화벽 규칙을 제안한다(직접 바꾸지 않는다).

### 4.4 확인

```sh
docker compose config --quiet && echo OK
docker compose config --profiles
grep -cE '^(DESK_VERSION|PUBLIC_ORIGIN|POSTGRES_PASSWORD)=.+' .env   # 3이어야 한다
```

## 5. 이미지 받기와 기동

```sh
docker compose pull
docker compose up -d
```

- `pull`에서 `manifest unknown`이 나오면 `DESK_VERSION`이 틀렸거나 `v`를 붙인 것이다.
- 장기 메모리를 켰으면 처음 한 번 `hindsight-models`가 모델(약 250MB)을 받고 끝난다(`Exited (0)`이 정상). `hindsight`는 준비까지 최대 5분 걸린다.
- `docrunner`, `backup`은 gateway가 토큰을 쓸 때까지 기다리므로 처음 2~3분은 `health: starting`일 수 있다.

## 6. 동작 확인

최대 5분 동안 3초 간격으로 확인한다.

```sh
PORT=$(grep -E '^HTTP_PORT=' .env | cut -d= -f2); PORT=${PORT:-8080}
BIND=$(grep -E '^HTTP_BIND=' .env | cut -d= -f2)
case "$BIND" in ""|0.0.0.0|127.0.0.1) HOST=127.0.0.1 ;; *) HOST=$BIND ;; esac
BASE="http://$HOST:$PORT"
for i in $(seq 1 100); do
  body=$(curl -fsS --max-time 5 "$BASE/api/health" 2>/dev/null) && echo "$body" | grep -q '"status":"ok"' && break
  sleep 3
done
echo "$body"
curl -fsS "$BASE/api/system/status"; echo
docker compose ps
```

확인 조건:

1. `/api/health`가 `{"status":"ok","version":"<버전>", ...}`이다. `"degraded"`면 `checks`에서 `down`인 항목을 보고 [문제 해결](#8-문제-해결)로 간다.
2. `/api/system/status`의 `installed`가 `false`다(새 설치). `true`면 이미 설치된 데이터가 있는 것이므로 멈추고 사용자에게 알린다.
3. `docker compose ps`에서 모든 서비스가 `running`이고 healthcheck가 있는 서비스는 `healthy`다. 기본으로 뜨는 서비스: `gateway`, `postgres`, `radicale`, `meilisearch`, `docrunner`, `backup`, `terminal`, `docker-proxy`, `samba`. 프로필에 따라 `caddy`, `hindsight`, `hindsight-postgres`, `tailscale`, `kdeconnect`가 더 있다.
4. A~D 방식이면 바깥 주소로도 확인한다: `curl -fsS https://<도메인>/api/health`. C 방식은 `-k`를 붙인다.
5. `docker compose logs --tail=200 gateway`에 `error`/`fatal` 수준 로그가 반복되지 않는다.

## 7. 사용자에게 넘기기

설정 토큰을 꺼낸다. 이 값은 채팅으로 사용자에게만 알려 주고 파일이나 커밋에 남기지 않는다.

```sh
docker compose logs gateway 2>&1 | grep "설정 토큰" | tail -1
# 로그에 없으면 (로그가 잘렸을 때)
docker compose exec gateway cat /config/setup-token
```

사용자에게 다음을 알린다.

1. 브라우저로 `PUBLIC_ORIGIN`(E 방식이면 `http://<서버 IP>:<포트>`)을 연다.
2. 설정 토큰을 넣고 마법사를 끝낸다: 기본 정보 → 패스워드 → 패스키 → **복구 코드(서버 밖에 보관)**.
3. 다른 서버의 백업으로 시작하려면 토큰 다음 화면에서 **백업에서 복원**을 고른다([backup.md](backup.md#새-서버로-옮기기)).

사용자가 끝냈다고 하면 `curl -fsS $BASE/api/system/status`의 `installed`가 `true`인지 확인한다.

그다음 설치 직후 할 일을 안내한다(에이전트가 대신하지 않는다).

- **백업**: 백업 앱에서 백업 암호(서버 밖에 따로 보관)와 저장소를 등록하고 "지금 백업"을 한 번 돌린다.
- **마스터 키**: `config` 볼륨의 `master.key`가 시크릿 암호화 키다. 백업에 함께 들어간다.
- **SMB**: 설정 → 네트워크 드라이브에서 SMB 전용 계정을 만든다. 445는 내부망/VPN에서만 쓴다.
- **LLM**: 에이전트 기능을 쓰려면 "LLM 설정" 앱에서 provider와 기본 모델을 고른다.
- **폰 연결**(켰을 때): 폰 연결 앱에서 폰의 tailnet IP를 추가하고 페어링한다([install.md](install.md#폰-연결-8단계)).
- **업그레이드**는 나중에 레포 폴더에서 `git pull && git checkout v<새 버전> && ./scripts/upgrade.sh <새 버전>`.

마지막으로 다음 형식으로 보고한다.

```text
Desk Station <버전> 설치 완료
- 경로: <설치 경로>
- 접속: <PUBLIC_ORIGIN>
- 접속 방식: <A~E>
- 프로필: <COMPOSE_PROFILES 또는 없음>
- 공개 포트: <HTTP_BIND>:<HTTP_PORT>, SMB <SMB_PORT>, (caddy면) 80/443
- 상태: /api/health ok, 서비스 <n>개 정상
- 사용자가 할 일: 설치 마법사, 백업 설정, (선택) SMB/LLM/폰 연결
- 주의: <발견한 문제나 사용자가 결정해야 할 것>
```

## 8. 문제 해결

| 증상                                                              | 원인과 조치                                                                                                                                        |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| gateway가 계속 재시작, 로그에 `환경변수 설정이 올바르지 않습니다` | 로그에 나온 키 이름을 고친다. 흔한 경우: `PUBLIC_ORIGIN`에 경로나 끝 `/`가 있음, `TLS_CERT`/`TLS_KEY` 중 하나만 설정, `DESK_SETUP_TOKEN` 24자 미만 |
| `pull`에서 `manifest unknown` / `not found`                       | `DESK_VERSION` 오타 또는 `v` 접두사. `git tag`에 있는 버전인지 확인. arm/amd 외 아키텍처는 지원하지 않는다                                         |
| `pull`에서 `denied`                                               | GHCR 일시 오류이거나 `DESK_IMAGE_PREFIX` 오타. 값은 소문자 `ghcr.io/bananamilk452/desk-station`                                                    |
| `port is already allocated`                                       | 해당 포트를 쓰는 프로세스를 사용자에게 알리고, `HTTP_PORT`/`SMB_PORT`를 바꾼다                                                                     |
| health가 `degraded`, `search: down`                               | Meilisearch는 gateway가 키 파일을 만든 뒤에 뜬다. 1~2분 기다린다. 계속이면 `docker compose logs meilisearch`                                       |
| health가 `degraded`, `db: down`                                   | `docker compose logs postgres`. `POSTGRES_PASSWORD`를 첫 기동 뒤에 바꿨다면 원래 값으로 되돌린다                                                   |
| 설정 토큰이 로그에 없음                                           | 이미 설치됐거나(`installed: true`) 로그가 잘렸다. `docker compose exec gateway cat /config/setup-token`                                            |
| `docrunner`/`backup`이 `unhealthy`                                | 처음 150초는 정상이다. 그 뒤에도 그러면 `docker compose logs <서비스>`, gateway가 정상인지 먼저 본다                                               |
| `hindsight`가 오래 `starting`                                     | 최대 5분 정상. `hindsight-models`가 `Exited (0)`인지 본다. 0이 아니면 인터넷 연결 문제다                                                           |
| `tailscale`이 `/dev/net/tun` 오류                                 | 호스트에 TUN 모듈이 없다. `sudo modprobe tun`(허락 받고). LXC/일부 VPS는 호스트 설정이 필요하다                                                    |
| Caddy 인증서 발급 실패                                            | A: 도메인 DNS와 80/443 공개 여부. B: `CF_API_TOKEN` 권한, Caddyfile에서 B 블록만 켜졌는지. `docker compose logs caddy`                             |
| 브라우저에서 패스키가 안 됨                                       | HTTPS(또는 `localhost`)가 아니거나, 접속 주소가 `PUBLIC_ORIGIN`과 다르다                                                                           |
| `samba`가 445 바인드 실패                                         | 호스트가 445를 쓴다. `SMB_PORT`를 바꾸고, 설치 뒤 설정 → 앱 설정 → 파일의 "SMB 포트"도 같게 맞춘다                                                 |
| 서버에서는 되는데 다른 기기에서 접속이 안 됨 (A~C 제외)           | `HTTP_BIND`가 `127.0.0.1`이다. E 방식이면 `0.0.0.0`, 다른 호스트의 프록시면 이 서버의 LAN IP로 바꾸고 `docker compose up -d`                       |
| 접속이 403                                                        | `IP_ALLOWLIST`가 설정돼 있거나 설정 화면에서 대역을 제한했다. `.env`의 `IP_ALLOWLIST`로 복구한다                                                   |

해결되지 않으면 `docker compose ps`, `docker compose logs --tail=200 <서비스>` 결과에서 시크릿을 지운 뒤 사용자에게 보여 주고 묻는다.

## 9. 처음부터 다시 하기

**데이터가 모두 지워진다.** 사용자가 "볼륨까지 지우고 다시 설치"라고 명시했을 때만 한다.

```sh
cd <설치 경로>/infra
docker compose down -v
```

데이터를 남기고 컨테이너만 내리려면 `docker compose down`(볼륨 유지)을 쓴다.
