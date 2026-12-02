# 011. Web Push 지원 현황과 내부망 HTTPS 구성 (R4)

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 6.4, 7.11, TASK T1.29, T1.53~T1.61, 조사 R4

## 조사 결과 (2026-12-02)

### Web Push (MDN browser-compat-data 8.1.11, WebKit 블로그)

- `PushManager.subscribe` / `showNotification`: Chrome·Chrome Android 42+, Edge 17+, Firefox 44+, Firefox Android 48+, Safari 16+(macOS 13+), **iOS/iPadOS 16.4+는 홈 화면에 추가한 웹앱에서만**. iOS 26부터는 홈 화면에 추가한 사이트가 기본으로 웹앱으로 열린다.
- Firefox 72+와 Safari는 `subscribe()`/권한 요청을 사용자 동작(클릭) 안에서만 허용한다. Chrome/Edge는 VAPID(`applicationServerKey`)가 필수다.
- 알림 `actions` 버튼: Chrome 53+, Edge 18+, Firefox 152+. **Safari(macOS/iOS)는 미지원**.
- Declarative Web Push(서비스 워커 없이 `window.pushManager`): Safari 18.4+/iOS 18.4+, Firefox 162. Chrome은 아직 없음.
- Service Worker와 Push는 **보안 컨텍스트(HTTPS 또는 localhost)에서만** 동작한다. 평문 HTTP LAN IP(`http://192.168.x.x`)에서는 서비스 워커를 등록할 수 없다.
- Playwright: 기본 컨텍스트는 시크릿 모드라 Chrome Push가 동작하지 않고(공식 지원 요청은 not planned로 닫힘, microsoft/playwright#23954), 번들 Chromium은 Push 서비스 등록이 실패한다는 보고가 많다.
- `web-push` 4.0.0(2026-11)은 ESM/클래스 구조로 바뀌었고 타입 패키지가 아직 3.x API다.

### 내부망 HTTPS (Caddy)

- Caddy 최신 v2.11.9. 공식 `caddy:2` 이미지에는 DNS provider 모듈이 **없다**. `caddy:<ver>-builder` + `xcaddy build --with github.com/caddy-dns/<provider>`로 빌드해야 한다.
- DNS-01(Cloudflare): `tls { dns cloudflare {env.CF_API_TOKEN} }`, 토큰 권한 `Zone.Zone:Read` + `Zone.DNS:Edit`, 전파 확인이 실패하면 `resolvers 1.1.1.1`.
- `tls internal`(로컬 CA)은 각 기기에 루트 인증서를 직접 설치해야 신뢰된다. 컨테이너에서는 자동 신뢰 설치가 보장되지 않는다.

## 결정

- `web-push` **3.6.7** + `@types/web-push` 3.6.4를 쓴다(4.x는 타입이 따라오면 올린다). VAPID 키는 최초 기동 시 생성해 암호화 저장(ADR 005). subject는 `PUSH_SUBJECT` → HTTPS 공개 주소 → 예시 mailto 순서(localhost subject는 Apple이 거부).
- 채널 정책: 열린 탭이 활성(visible + focus)이면 토스트만, 아니면 Push. 탭은 SSE 연결 후 `POST /api/notifications/presence`로 활성 상태를 보고한다. "항상 둘 다" 옵션과 카테고리별 채널(auto/toast/push/both)을 둔다. SSE에는 항상 보내 알림 센터를 갱신한다.
- 같은 tag는 읽지 않은 알림 하나로 묶고(`count` 증가), Push `Topic` 헤더(tag의 sha256 앞 32자)와 SW `tag`로 OS 알림도 대체한다. 카테고리별 분당 발송 제한(기본 30). 발송은 pg-boss 작업(`notifications.deliver`)으로 처리한다.
- 404/410 응답 구독은 자동 삭제. 구독 엔드포인트는 HTTPS + 도메인(IP 리터럴/localhost/.local 금지)만 받는다.
- Service Worker(`apps/web/public/sw.js`): Push 표시, 클릭 시 같은 origin 딥링크(`/app/<id>?…`)로 이동, 액션 버튼은 `POST /api/notifications/:id/actions/:action`. Safari는 액션 버튼을 무시하므로 클릭 시 앱에서 처리한다.
- 설정 앱(알림)에서 보안 컨텍스트, SW/Push API, 권한, 구독, iOS 홈 화면 실행 여부를 점검해 안내한다(T1.60).
- HTTPS 구성 3가지를 문서화한다: (a) gateway 자체 TLS, (b) compose `caddy` 선택 프로필 + `infra/Caddyfile.example`(공개 도메인 / DNS-01 / tls internal), DNS 모듈 이미지는 `infra/caddy/Dockerfile`, (c) 기존 리버스 프록시. 프록시 뒤에서는 `TRUST_PROXY=true`.
- 실제 Push 수신 E2E는 설치된 Chrome + 영구 프로필로 수동 실행한다(`E2E_REAL_PUSH=1`, `e2e/push.real.spec.ts`). CI E2E는 토스트/알림 센터까지 검증한다.

## 결과

- 평문 HTTP LAN 접속에서는 Push/패스키가 비활성화되고 배너로 안내한다(SPEC 6.4).
- Declarative Web Push가 Chrome에도 들어오면 iOS 홈 화면 요건 완화와 함께 다시 검토한다.
