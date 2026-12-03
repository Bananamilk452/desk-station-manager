# 설치

## 준비

- Docker Engine + Compose v2
- 공개 주소(HTTPS 권장). 패스키, Web Push, OAuth가 이 주소에 묶인다 (ADR 011).

## 실행

```sh
cd infra
cp .env.example .env   # HTTP_PORT, PUBLIC_ORIGIN 정도만 채운다
docker compose up -d
docker compose logs gateway | grep "설정 토큰"   # 설치 마법사 토큰
```

브라우저로 `PUBLIC_ORIGIN`에 접속해 설치 마법사를 끝낸다.

공개 포트는 다음뿐이다.

| 서비스              | 포트                    | 용도                    |
| ------------------- | ----------------------- | ----------------------- |
| gateway             | `HTTP_PORT` (기본 8080) | 웹 패널                 |
| samba               | `SMB_PORT` (기본 445)   | 네트워크 드라이브 (SMB) |
| caddy (선택 프로필) | 80, 443                 | 자동 HTTPS              |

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

## 백업

`config` 볼륨(마스터 키 포함), `files-data`, `pg-data`, `dav-data`(캘린더/연락처 원본), `mail-data`(메일 원문 복제본, 메타는 `pg-data`)를 백업한다. `cache`, `samba-auth`는 백업하지 않아도 된다(9단계에서 restic 서비스 추가).
