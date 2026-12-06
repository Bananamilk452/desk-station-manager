# 040. kdeconnect: 헤드리스 kdeconnectd + D-Bus ↔ HTTP/WS 브리지, Tailscale 사이드카, 연락처는 kpeoplevcard 캐시

- 상태: 채택 (플러그인 허용 목록에 문자 추가: ADR 041)
- 날짜: 2026-12-06
- 관련: SPEC 7.5, 7.11, 7.13, 8절, TASK T8.1~T8.11, R7, R15

## 배경

SPEC 7.13: 폰 연동은 KDE Connect로 한다. Tailscale 사이드카 + `kdeconnect`가 `network_mode: service:tailscale`로 네트워크를 공유하고
(`TS_USERSPACE=false`, `/dev/net/tun`, `NET_ADMIN`), 데몬은 `dbus-run-session`으로 띄우고 D-Bus를 JSON/WebSocket으로 바꾸는 브리지(`dbus-next`)를 둔다.
폰의 tailnet IP를 직접 등록한다(브로드캐스트 탐색 불가). 범위: 기기 상태/배터리, 알림, 파일 보내기/받기, 클립보드, 핑, **연락처 가져오기**.
`[확인 필요]`: 헤드리스 구동 방법(R15), 연락처 플러그인 접근 방법(R7, ADR 021에서 8단계로 미룸).

## 조사 결과 (2026-12-06)

출처는 kdeconnect-kde 소스 태그 `v25.04.2`(invent.kde.org/network/kdeconnect-kde)와 실제 컨테이너 실행 결과다.

### 패키지/헤드리스 구동 (R15)

- Debian trixie 패키지 `kdeconnect` **25.04.2-1+deb13u1**(보안 업데이트판). forky/sid는 26.08. `node:26-trixie-slim`에 `--no-install-recommends`로 깔면 이미지 약 1.2GB(압축 315MB).
- `kdeconnectd`는 `QApplication`이라 Qt 플랫폼이 필요하다. `dbus-run-session -- kdeconnectd`만으로 뜨고 세션 버스에 `org.kde.kdeconnect`를 등록한다.
  KNotification 서버/BlueZ/UPower가 없다는 경고만 나고 동작에는 지장이 없다. root·`cap_drop: ALL`·읽기 전용 루트(`/tmp` tmpfs, 홈 볼륨)에서 확인했다.
- **클립보드**: 플러그인은 D-Bus로 내용을 주지 않는다. `sendClipboard()`(인자 없음)는 시스템 클립보드(`KSystemClipboard`)를 보내고, 폰에서 온 내용도 시스템 클립보드에만 쓴다.
  `QT_QPA_PLATFORM=offscreen`이면 클립보드가 프로세스 안에만 있어 밖에서 읽을 수 없다. → **Xvfb(가상 X, 64×64) + xclip**으로 같은 X 클립보드를 브리지가 읽고 쓴다(확인함).
- **받은 파일**: 공유 플러그인은 플러그인 설정 `incoming_path` 또는 XDG 다운로드 폴더에 쓰고, 끝나면 `shareReceived(url)` 시그널을 보낸다(자동으로 이름을 바꿔 덮어쓰지 않음).
  `~/.config/user-dirs.dirs`의 `XDG_DOWNLOAD_DIR`로 inbox 볼륨을 가리키게 했다.

### D-Bus 인터페이스 (R15, 25.04.2)

| 객체 경로                                | 인터페이스                             | 쓰는 것                                                                                                                                                                                                                       |
| ---------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/modules/kdeconnect`                    | `org.kde.kdeconnect.daemon`            | `devices(bb)`, `selfId`, `announcedName`/`setAnnouncedName`, `forceOnNetworkChange`, 속성 `customDevices`(쓰기, `as`)·`pairingRequests`, 시그널 `deviceAdded/Removed/VisibilityChanged/ListChanged`, `pairingRequestsChanged` |
| `…/devices/<id>`                         | `org.kde.kdeconnect.device`            | 속성 `name/type/isReachable/isPaired/pairState(0~3)/verificationKey`, `loadedPlugins`, `setPluginEnabled(sb)`, `requestPairing/acceptPairing/cancelPairing/unpair`, 시그널 `pairStateChanged/reachableChanged`                |
| `…/battery`                              | `.device.battery`                      | 속성 `charge/isCharging`, 시그널 `refreshed`                                                                                                                                                                                  |
| `…/ping`                                 | `.device.ping`                         | `sendPing(s)`                                                                                                                                                                                                                 |
| `…/notifications`, `…/notifications/<n>` | `.device.notifications(.notification)` | `activeNotifications`, 시그널 `notificationPosted/Updated/Removed`, 알림 속성 `appName/title/text/ticker/dismissable`, `dismiss()`                                                                                            |
| `…/share`                                | `.device.share`                        | `shareUrl(s)`, 시그널 `shareReceived(s)`                                                                                                                                                                                      |
| `…/clipboard`                            | `.device.clipboard`                    | `sendClipboard()`                                                                                                                                                                                                             |
| `…/contacts`                             | `.device.contacts`                     | `synchronizeRemoteWithLocal()`, 시그널 `localCacheSynchronized(as)`                                                                                                                                                           |

- 수동 주소: `customDevices`를 쓰면 데몬이 그 IP의 UDP 1716으로 identity를 보내고(`forceOnNetworkChange`), 폰이 TCP로 붙는다. 같은 목록을 다시 쓰면 아무 일도 없어 브리지가 `forceOnNetworkChange`를 따로 부른다.
- 페어링(프로토콜 v8): `kdeconnect.pair {pair, timestamp}`. 확인 코드는 SHA-256(두 공개키 DER 큰 것+작은 것+timestamp) 앞 8자이고 D-Bus `verificationKey`로 읽힌다(양쪽에서 같은 값을 확인함).
- **플러그인 로딩**: 페어링되면 기기 능력과 상관없이 설치된 플러그인이 거의 다 로드됐다(`runcommand`, `mousepad`, `sftp`, `remotekeyboard`, `lockdevice` 등 27개).

### 연락처 플러그인 (R7)

- 플러그인 `kdeconnect_contacts`: 연결/`synchronizeRemoteWithLocal` 때 폰에 `request_all_uids_timestamps` → 바뀐 것만 `request_vcards_by_uid` → 폰이 보낸 vCard를
  `~/.local/share/kpeoplevcard/kdeconnect-<deviceId>/<uid>.vcf`에 쓰고(경로 탈출 검사 있음) `localCacheSynchronized(uids)`를 보낸다. vCard에는 `X-KDECONNECT-TIMESTAMP`가 붙는다.
- 즉 D-Bus로는 동기화만 시키고 내용은 **파일 캐시를 읽어야** 한다. 폰이 응답하지 않으면 시그널이 오지 않는다.

### 라이브러리

- `dbus-next` 0.10.2: 마지막 릴리스 2022-04, `event-stream@3.3.4` 고정 의존. 유지보수가 멈췄다.
- `@homebridge/dbus-native` 0.7.9(2026-08, MIT): sidorares/dbus-native의 유지보수 포크(homebridge 팀, 2026년에도 릴리스). 저수준 메시지 API(`invoke`, 시그널 이벤트)로 충분하다.
- Tailscale 이미지: `tailscale/tailscale:v1.106.4`(2026-12-04, 안정판, `latest`는 v1.104.7에 머물러 있어 버전+다이제스트로 고정).

### 실제 동작 확인

가짜 폰(`e2e/mock-phone`, Node만으로 KDE Connect v8 구현: UDP identity → TCP → TLS(폰이 TLS 서버) → identity 재교환, 자체 서명 EC 인증서 CN=deviceId)을
실제 kdeconnectd에 붙여 검색·페어링(양쪽 확인 코드 일치)·배터리·알림/닫기·파일 양방향·클립보드 양방향·연락처 동기화·핑을 확인했다.

## 결정

1. **이미지** `services/kdeconnect` (T8.3): `node:26-trixie-slim` + `kdeconnect=25.04.2-1+deb13u1`, dbus, xvfb, xclip, tini. 사용자 `desk`(UID 1000, gateway와 같은 UID).
   `dbus-run-session -- node main.ts`로 띄우고, `main.ts`가 Xvfb와 kdeconnectd를 자식으로 띄워 죽으면 다시 띄운다.
2. **플러그인 허용 목록**: battery, clipboard, contacts, notifications, ping, share의 `.so`만 남기고 나머지는 **이미지에서 지운다**(원격 명령·원격 입력·SFTP·잠금 등).
   브리지는 페어링 직후와 시작 시 허용 목록 밖 플러그인을 `setPluginEnabled(false)`로 한 번 더 끈다. SMS·원격 입력(T8.12)은 후속.
3. **브리지** (T8.4): `@homebridge/dbus-native`(SPEC의 `dbus-next` 대신, 유지보수 이유). HTTP(:7690) + WS `/events`.
   - 🔒 gateway 내부 토큰(Bearer, gateway가 만들어 `kdeconnect-token` 볼륨에 0600으로 씀, 상수 시간 비교). 이 컨테이너는 tailscale과 네트워크를 공유해 포트가 tailnet에도 보이므로,
     **원격 주소나 받은 로컬 주소가 tailnet(100.64/10, fd7a:115c:a1e0::/48)이면 토큰 확인 전에 끊는다.**
   - 기기 ID(`[A-Za-z0-9_]{16,64}`)/알림 ID(숫자)를 검사한 뒤에만 D-Bus 경로를 만든다. 응답은 `@desk/shared`의 zod 스키마 형식이고 gateway가 다시 검증한다.
   - 보내기: 파일 볼륨(읽기 전용 마운트) 안의 **일반 파일**인지 realpath로 다시 확인하고 `file://` URL로 `shareUrl`. 받기: `shareReceived` URL이 inbox 바로 아래일 때만 이벤트로 보낸다.
   - 연락처: `synchronizeRemoteWithLocal` 후 `localCacheSynchronized`를 15초 기다리고 캐시 폴더의 `*.vcf`(일반 파일, 200KB 이하)를 읽는다. 시간이 지나면 캐시를 `stale: true`로 준다.
   - 클립보드: 1.5초마다 X 클립보드를 읽어 바뀌면(브리지가 쓴 값 제외) 이벤트. 내용은 로그/감사 로그에 남기지 않는다.
4. **compose** (T8.2, T8.5): 프로필 `phone`. `tailscale`(커널 TUN, `NET_ADMIN` + `/dev/net/tun`, `ts-state` 볼륨, 포트 비공개) + `kdeconnect`(`network_mode: service:tailscale`,
   `cap_drop: ALL`, 읽기 전용 루트, `kdeconnect-state`(홈: 인증서/페어링/연락처 캐시), `kdeconnect-inbox`, 파일 볼륨 읽기 전용).
   - SPEC은 "tailscale을 internal 네트워크에 붙인다"였지만, tailnet에 노출된 컨테이너가 postgres/radicale 등에 닿지 않게 **gateway + tailscale만 있는 `phone` 네트워크(internal)**를 따로 둔다.
     제어 서버/DERP 접속은 `tailscale-egress`. gateway는 `http://tailscale:7690`으로 브리지에 닿는다. `compose.test.ts`가 확인한다.
5. **gateway** (T8.6~T8.11, `/api/kdeconnect`, 코어 서비스):
   - 주소 등록: IP 리터럴, tailnet 또는 사설망만(공인/루프백/링크로컬/멀티캐스트 거부, 임의 인터넷 호스트로 UDP를 보내지 않게). 🔒 재인증.
   - 페어링 요청/수락: 🔒 재인증 + 확인 코드 표시, 감사 로그(확인 코드 포함). 거절/해제는 권한을 줄이므로 바로.
   - 알림 미러링: 새 폰 알림을 `kdeconnect.phone`으로 `notify`(tag로 묶음, 설정으로 끔). 페어링 요청은 `kdeconnect.pairing`, 받은 파일은 `kdeconnect.file`.
   - 받은 파일: inbox 파일 이름 검증(구분자/제어 문자/`..` 거부, 일반 파일만) → 설정 `receiveDir`(기본 `/폰에서 받은 파일`)을 `resolveSafePath(agentWrite)`로 검증
     (**`/.agent` 등 보호 폴더·`.desk` 거부: 폰이 스킬을 심는 지속형 인젝션 방지**) → 이름 충돌 시 번호 → 이동, 검색 인덱스 갱신, 알림, 감사 로그. 시작 시 1분 넘은 inbox 파일을 정리한다.
   - 보내기: `resolveSafePath(mustExist)` + 일반 파일 확인 후 브리지에 가상 경로만 넘긴다. 에이전트 도구 `send_phone_file`은 **external**(승인 + 본인 확인, 카드에 파일/크기/기기).
   - 클립보드: 폰 → 메모리에만 최근 값 1개(설정으로 끔), 데스크 → 폰은 감사 로그에 길이만.
   - 연락처(T8.11): 브리지 vCard를 `.vcf` 하나로 묶어 돌려주고, 연락처 앱 가져오기 화면의 **"폰 (KDE Connect)" 탭**이 기존 `vcf` 미리보기/중복 감지/병합 흐름(ADR 021)에 넣는다.
     다시 누르면 폰 최신 내용으로 다시 비교한다(수동 재동기화).
6. **화면** `modules/kdeconnect` "폰 연결": tailnet IP 등록, 기기 목록(연결/페어링/배터리), 페어링(확인 코드), 핑, 알림 목록/닫기, 파일 보내기(경로 또는 파일 앱에서 끌어 놓기)·받은 파일, 클립보드, 연락처 가져오기.

## 결과

- 장점: KDE Connect 공식 데몬을 그대로 써서 폰 앱(Android/iOS)과 호환된다. 원격 명령류 코드가 이미지에 없다. tailnet 쪽에서 브리지로 들어오는 길을 막았다.
- 단점: 이미지가 크다(약 1.2GB, Qt/KF6). 클립보드 때문에 Xvfb가 돈다. 데몬 내부 상태(전송 진행률 등)는 D-Bus로 보이지 않아 "보냄"은 전송 시작 기준이다.
  kdeconnectd 메이저 업데이트 때 D-Bus 이름/속성이 바뀔 수 있다(버전 고정, 업데이트 시 E2E로 확인).
- 새 의존성: `@homebridge/dbus-native` 0.7.9(MIT). 이미지: `kdeconnect` 25.04.2(Debian, GPL-2.0/3.0 — 별도 컨테이너 프로세스로 실행, 코드 링크 없음),
  `tailscale/tailscale:v1.106.4`(BSD-3-Clause, 다이제스트 고정).
- 다시 검토할 조건: SMS/원격 입력(T8.12)을 넣을 때 플러그인 허용 목록을 넓히는 ADR. Debian이 kdeconnect를 26.x로 올리면 D-Bus 표를 다시 확인한다.
