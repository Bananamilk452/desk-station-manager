# 005. 시크릿 암호화: libsodium XChaCha20-Poly1305, 마스터 키 로딩 순서

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 5.3, 6.1, TASK T1.2, T1.3, T1.4, T1.5

## 배경

API 키, OAuth 토큰, 메일 자격증명, 세션 키, VAPID 개인 키 같은 시크릿은 DB(`secrets` 테이블)에 저장하되 마스터 키로 암호화해야 한다. SPEC은 `libsodium` 또는 `age` 중 하나를 고르게 한다.

## 조사 결과 (2026-12-02)

- `libsodium-wrappers` 0.8.4 (2026-04 릴리스, WASM, 네이티브 빌드 불필요, 타입 내장). 대칭 AEAD(`crypto_aead_xchacha20poly1305_ietf_*`)를 바로 쓸 수 있고 AAD(추가 인증 데이터)를 지원한다.
- `age-encryption` 0.3.1은 파일/스트림 암호화 형식이다. 짧은 값 수천 개를 DB에 저장하기엔 헤더가 크고, AAD 개념이 없다. 공개 키 수신자 모델은 단일 서버에서 필요 없다.
- `sodium-native`는 네이티브 빌드가 필요해 이미지 빌드가 무거워진다.

## 결정

- **libsodium-wrappers 0.8.4**를 쓴다. 알고리즘은 XChaCha20-Poly1305 IETF AEAD(192비트 무작위 nonce라 nonce 충돌 걱정이 없다).
- 저장 형식: `v1.` + base64url(nonce 24바이트 ‖ 암호문+태그). 버전 접두사로 나중에 알고리즘을 바꿀 수 있게 한다.
- **AAD = 시크릿 이름**(`settings:<module>:<field>` 등). DB에서 암호문을 다른 행으로 옮겨 붙이면 복호화가 실패한다.
- 마스터 키(32바이트) 로딩 순서: `MASTER_KEY` 환경변수(base64/hex) → `MASTER_KEY_FILE`(Docker secret, 기본 `/run/secrets/desk_master_key`) → `CONFIG_DIR/master.key` → 없으면 생성해 `0600`으로 저장(`wx` 플래그로 동시 생성 방지). 명시한 `MASTER_KEY_FILE`이 없으면 새로 만들지 않고 기동을 멈춘다.
- 세션 키(HMAC용 32바이트)와 VAPID 키 쌍은 최초 기동 시 생성해 `secrets`에 암호화 저장한다.
- 시크릿 원문은 `registerSecretValue()`로 로그 마스킹 대상에 등록한다. pino의 경로 redact + `formatters.log`의 키 이름 기반 깊은 마스킹 + 등록된 원문 치환을 함께 쓴다.

## 결과

- 마스터 키를 잃으면 시크릿을 복구할 수 없다. 설치 마법사에서 키 위치를 보여 주고 백업을 경고한다. 9단계 백업 대상에 config 볼륨을 넣는다.
- 키 교체(rotation)는 아직 없다. 필요해지면 `v2` 형식과 재암호화 CLI를 추가한다.
