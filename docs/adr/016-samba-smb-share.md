# 016. Samba: 자체 이미지, smbpasswd 공유 파일로 SMB 전용 계정 관리

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 6.4, 7.1, 8, TASK T2.34~T2.37

## 배경

파일 볼륨을 SMB로 공유한다. SMB 계정은 웹 로그인과 분리되어야 하고 설정 화면에서 바꿀 수 있어야 한다(SPEC 6.4). gateway와 samba가 같은 볼륨에 쓰므로 파일 소유자가 맞아야 한다(T2.36).

## 조사 결과

- 공개 이미지(`dperson/samba`는 보관됨, 그 밖의 이미지들)는 환경변수로 계정을 만든다. 실행 중에 계정을 바꾸려면 컨테이너를 다시 만들어야 하고, 평문 비밀번호를 compose/env에 둬야 한다.
- Samba의 `passdb backend = smbpasswd:<파일>`은 NT 해시만 담은 텍스트 파일로 인증한다. 백엔드는 인증할 때마다 파일을 다시 연다(실제로 파일만 바꿔서 재시작 없이 로그인되는 것을 확인했다). 계정 이름의 유닉스 사용자가 있어야 한다.
- NT 해시는 MD4(UTF-16LE(비밀번호)). Node 24의 OpenSSL 3는 MD4를 legacy provider로만 제공한다.
- Docker Desktop(Windows)은 호스트가 445를 쓰므로 그대로 공개할 수 없다.

## 결정

1. `services/samba`에 Debian trixie + samba 이미지를 직접 만든다. 공유 하나(`files`), SMB2.10 이상, NTLMv2만, 게스트 금지, NetBIOS 끔, `veto files = /.desk/`(휴지통/임시 파일 숨김·접근 금지), `force user/group = desk`, `create mask 0664`, `directory mask 0775`.
2. gateway의 files 모듈이 공유 볼륨(`samba-auth`, gateway `/data/samba` 읽기/쓰기, samba 읽기 전용)에 `smbpasswd` 파일(0600)을 쓴다. 평문은 저장하지 않는다. MD4는 직접 구현하고 RFC 1320 테스트 벡터로 검증한다.
3. 설정 → 네트워크 드라이브에서 만들고/바꾸고/지운다. 변경은 **재인증**이 필요하고(ADR 012의 `x-desk-reauth` 헤더), 감사 로그에는 사용자 이름만 남긴다. 비밀번호는 12자 이상.
4. samba entrypoint가 3초마다 파일 변경을 확인해 계정 이름의 유닉스 사용자를 만든다(UID는 PUID로 같게). 파일은 항상 `desk`(PUID/PGID, 기본 1000 = gateway의 node 사용자)로 만들어진다.
5. 포트는 `SMB_PORT`(기본 445)로 공개한다. 설치 문서, `.env.example`, 설치 마법사(1단계), 설정 화면에서 **445를 인터넷에 열지 말라**고 경고한다.
6. 헬스체크는 `smbcontrol smbd ping`(게스트 금지라 `smbclient -L -N`은 실패한다).

## 결과

- 계정 변경이 컨테이너 재시작 없이 몇 초 안에 반영된다.
- `samba-auth` 볼륨을 잃으면 SMB 계정만 다시 만들면 된다 (백업 대상 아님).
- 다른 UID로 gateway를 돌리면 `PUID/PGID`와 gateway의 `user:`를 함께 바꿔야 한다.
- E2E(`e2e/phase2.spec.ts`, `E2E_SMB=1`)가 samba 컨테이너의 `smbclient`로 웹에서 만든 파일을 보고, SMB로 만든 파일이 웹에 실시간으로 보이는지 확인한다.
