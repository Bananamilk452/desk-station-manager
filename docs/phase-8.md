# 8단계 정리: kdeconnect (폰 연결)

완료 기준(TASK/SPEC 9절): 폰 알림/파일 전송/연락처 가져오기가 동작한다.

- 헤드리스 kdeconnectd, D-Bus 인터페이스, 연락처 플러그인, 브리지, Tailscale 사이드카: [ADR 040](adr/040-kdeconnect-headless-dbus-bridge.md) (R15, R7)
- 문자(SMS, T8.12 중 문자): [ADR 041](adr/041-kdeconnect-sms.md)
- 설치/운영: [install.md](install.md) "폰 연결 (8단계)"

## 확인 방법

| 기준                                                                                                            | 자동 검증                                                                         | 화면 (`docs/screenshots/phase-8/`) |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------- |
| 폰 tailnet IP 등록(🔒 재인증, tailnet/사설망만) → 폰이 보인다                                                   | `e2e/phase8.spec.ts` 1번, `kdeconnect.integration.test.ts`, `server.test.ts`      | -                                  |
| 🔒 페어링: 확인 코드가 양쪽에서 같다(가짜 폰이 직접 계산), 수락은 재인증, 감사 로그                             | E2E 1번, `kdeconnect.integration.test.ts`                                         | `01`                               |
| 기기 상태/배터리/핑                                                                                             | E2E 1번                                                                           | `02`                               |
| 폰 알림 → 폰 앱 목록 + 알림 센터(`kdeconnect.phone`), 닫으면 폰에서도 닫힘                                      | E2E 2번, `kdeconnect.test.ts`                                                     | `03`                               |
| 파일 데스크 → 폰(🔒 파일 볼륨 안의 일반 파일만), 폰 → 데스크(`/폰에서 받은 파일`, 이름 충돌)                    | E2E 3번, `kdeconnect.test.ts`(보호 폴더/`.desk` 거부, 링크), `server.test.ts`     | `04`                               |
| 클립보드 양방향 (감사 로그에 내용 없음)                                                                         | E2E 4번, `server.test.ts`                                                         | `05`                               |
| 연락처: 폰 vCard(2.1 포함) → 연락처 가져오기 화면(중복 감지/병합 미리보기) → 반영                               | E2E 5번, `vcard21.test.ts`, `server.test.ts`                                      | `06`                               |
| 🔒 에이전트 `send_phone_file`(external): 승인 + 본인 확인 후에만 전송                                           | E2E 6번, `kdeconnect.test.ts`                                                     | `07`                               |
| 문자: 대화 목록(연락처 이름) → 대화 보기 → 답장 → 새 문자 실시간 표시, 새 대화는 확인 창, 감사 로그에 본문 없음 | E2E 7번, `server.test.ts`, `kdeconnect.test.ts`, `kdeconnect.integration.test.ts` | `08`                               |
| 🔒 에이전트 `send_sms`(external): 승인 + 본인 확인 후에만 전송                                                  | E2E 8번, `kdeconnect.test.ts`                                                     | `09`                               |
| 🔒 브리지: 토큰 필수, tailnet에서 온 연결 차단, ID 형식 검사, 플러그인 허용 목록                                | `services/kdeconnect/src/server.test.ts`                                          | -                                  |
| 🔒 compose: tailscale(커널 TUN) + kdeconnect(권한 없음, 네트워크 공유), `phone` 네트워크 분리                   | `compose.test.ts`                                                                 | -                                  |

통합 테스트(DB): `TEST_DATABASE_URL=postgres://desk:desk@localhost:5432/desk pnpm test`.

E2E는 `--profile phone`으로 띄운 스택에서 돈다(`docker compose -f compose.yaml -f compose.e2e.yaml --profile phone up -d`).
`compose.e2e.yaml`이 실제 Tailscale 대신 네트워크 자리만 잡고, **실제 kdeconnect 이미지**가 가짜 폰(`e2e/mock-phone`, KDE Connect 프로토콜 v8을 Node만으로 구현)과
`phone-lan`(172.31.250.0/24)에서 통신한다. 8단계만 다시 돌릴 때는 `pnpm exec playwright test e2e/phase8.spec.ts`.

## 구성 요약

- **services/kdeconnect** (T8.3~T8.5): `node:26-trixie-slim` + Debian `kdeconnect` 25.04.2(고정) + Xvfb/xclip(클립보드) + `@homebridge/dbus-native` 브리지(:7690, HTTP + WS `/events`).
  `dbus-run-session` 안에서 Xvfb와 kdeconnectd를 지켜본다. 플러그인은 배터리/클립보드/연락처/알림/핑/공유/문자 7개만 이미지에 남겼다. 사용자 `desk`(UID 1000), 읽기 전용 루트, `cap_drop: ALL`.
- **compose** (T8.2): 프로필 `phone`. `tailscale`(v1.106.4 다이제스트 고정, `TS_USERSPACE=false`, `/dev/net/tun`, `NET_ADMIN`, `ts-state`) + `kdeconnect`(`network_mode: service:tailscale`).
  gateway와 tailscale만 있는 `phone` 네트워크(internal), Tailscale 외부 통신은 `tailscale-egress`. 볼륨: `ts-state`, `kdeconnect-state`, `kdeconnect-token`, `kdeconnect-inbox`.
- **gateway** (T8.6~T8.11, ADR 041): `/api/kdeconnect`(상태, 주소, 페어링, 핑, 알림 닫기, 파일 보내기, 클립보드, 연락처, 문자), 브리지 이벤트 → 알림 미러링/받은 파일 반영/클립보드, 에이전트 `send_phone_file`·`send_sms`, `moduleHealth`에 `kdeconnect`.
- **화면**: "폰 연결" 앱(주소 등록, 기기, 페어링 확인 코드, 배터리, 알림, 파일, 클립보드, 연락처, 문자). 연락처 앱 가져오기에 "폰 (KDE Connect)" 탭.
- **연락처 파서**: vCard 2.1(값 없는 매개변수, quoted-printable, CHARSET)을 3.0으로 정리해 읽는다. 깨진 카드 하나 때문에 파일 전체를 버리지 않는다.

## 새 의존성/이미지

| 패키지/이미지                    | 버전                  | 라이선스     | 이유                                                                        |
| -------------------------------- | --------------------- | ------------ | --------------------------------------------------------------------------- |
| `@homebridge/dbus-native`        | 0.7.9                 | MIT          | D-Bus 클라이언트. SPEC의 `dbus-next`는 2022년 이후 릴리스가 없어 대신 씀    |
| `kdeconnect` (Debian trixie)     | 25.04.2-1+deb13u1     | GPL-2.0/3.0  | SPEC 지정 (KDE Connect 데몬). 별도 컨테이너 프로세스로 실행                 |
| `xvfb`, `xclip`, `dbus` (Debian) | trixie                | MIT/X11, GPL | 클립보드 플러그인이 시스템 클립보드만 보기 때문 (ADR 040)                   |
| `tailscale/tailscale`            | v1.106.4 (다이제스트) | BSD-3-Clause | SPEC 지정 (KDE Connect 전용 사이드카). `latest`가 뒤처져 있어 버전으로 고정 |

## 남은 일 / 다음 단계로 넘긴 것

- T8.12 중 문자는 넣었다(ADR 041). 원격 입력, MMS 첨부, 이중 SIM 선택은 후속이다. 원격 입력을 넣을 때 플러그인 허용 목록을 넓히는 ADR이 필요하다.
- kdeconnectd는 문자 대화를 데몬 메모리에 기억한다. 폰에서 지운 대화는 데몬을 다시 시작할 때까지 목록에 남을 수 있다.
- 실제 Android/iOS 폰과 실제 Tailscale로는 확인하지 않았다(SPEC 10절 8항: 실제 계정/기기 대신 목). 가짜 폰은 실제 kdeconnectd와 프로토콜 v8로 통신한다.
  실기기 첫 연결 때 확인할 것: 확인 코드 일치, 알림/파일/연락처(vCard 2.1, quoted-printable 한글), 문자 대화/보내기.
- 파일 전송 진행률/완료는 kdeconnectd가 D-Bus로 알려 주지 않아 "보냄"은 전송 시작 기준이다.
- 받은 파일 목록과 폰 클립보드는 gateway 메모리에만 있다(재시작하면 비워짐, 파일 자체는 파일 볼륨에 남음).
