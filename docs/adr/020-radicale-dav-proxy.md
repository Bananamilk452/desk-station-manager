# 020. Radicale와 `/dav` 프록시, DAV 앱 비밀번호

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 5, 7.4, 7.5, TASK T3.10~T3.13, T3.16, T3.25, T3.30

## 배경

로컬 캘린더와 연락처의 원본은 Radicale(CalDAV/CardDAV)이다. Radicale은 내부 전용이고, 폰(DAVx⁵ 등)은 gateway의 `/dav/*`를 거쳐
동기화한다. 폰에는 메인 패스워드 대신 설정에서 발급/폐기하는 앱 비밀번호를 쓴다 (SPEC 7.4).

## 조사 결과 (2026-12-03)

- Radicale 3.9.2 (PyPI, 2026-11). 공식 컨테이너 이미지는 없다. 리버스 프록시 뒤에서는 `auth type = http_x_remote_user`로
  프록시가 넘긴 `X-Remote-User`를 사용자로 쓰고, 하위 경로에 둘 때는 `X-Script-Name` 헤더로 접두사를 알려 준다
  ([문서](https://radicale.org/v3.html#reverse-proxy)). 헤더는 무조건 믿으므로 프록시만 접속할 수 있어야 한다.
- `rights type = owner_only`면 자기 컬렉션만 접근한다.

## 결정

1. `services/radicale`: `python:3.13-alpine` + `pip install radicale==3.9.2`, UID/GID 1000, `dav-data` 볼륨(백업 대상), 웹 UI 끔.
   compose의 **internal 네트워크에만** 붙인다. gateway는 `RADICALE_URL=http://radicale:5232`.
2. 사용자 이름은 **`desk` 하나**(단일 사용자). 홈은 `/desk/`, 기본 캘린더 `/desk/calendar/`, 기본 주소록 `/desk/contacts/`
   (캘린더/연락처 모듈이 시작할 때 없으면 만든다).
3. **`/dav/*` 프록시** (`apps/gateway/src/dav/proxy.ts`):
   - HTTP Basic(`desk` + 앱 비밀번호)로만 인증한다. 웹 세션 쿠키와 메인 패스워드는 받지 않는다.
   - 경로는 `/dav` 아래의 `/`와 `/desk/…`만 넘긴다. `..`, `.`, 인코딩된 `/`·`\`·NUL은 거부한다.
   - 클라이언트가 보낸 `Authorization`, `Cookie`, `X-Remote-User`, `X-Script-Name`, `X-Forwarded-*`는 버리고 gateway가
     `X-Remote-User: desk`, `X-Script-Name: /dav`를 붙인다. 응답의 `Set-Cookie`는 버린다.
   - IP allowlist는 그대로 적용된다. `/.well-known/caldav|carddav`는 `/dav/`로 301 (RFC 6764).
   - 인증 실패만 세는 지수 백오프(5회 무료, 2초부터 최대 15분). DAV 클라이언트는 동기화마다 요청이 많아 성공 요청은 세지 않는다.
     10회 연속 실패하면 `security.login_failed` 알림과 감사 로그를 남긴다.
4. **앱 비밀번호** (`dav_app_passwords`): `xxxxx-xxxxx-xxxxx-xxxxx`(혼동 문자를 뺀 31자 알파벳, 약 99비트). 원문은 발급 응답에서
   한 번만 보여 주고, DB에는 세션 키 HMAC만 둔다(무작위 값이라 느린 해시가 필요 없다). 발급/폐기는 재인증 + 감사 로그. 최대 20개.
5. 서버 모듈은 `ctx.localDav`(홈 URL + `X-Remote-User` 헤더)로 Radicale에 직접 접속한다. 폰에서 바꾼 내용은 Radicale에 바로
   반영되고, 웹은 다음 조회/동기화에서 본다 (양방향, T3.30).

## 결과

- internal 네트워크의 다른 컨테이너(현재 postgres뿐)는 `X-Remote-User`를 위조할 수 있다. 신뢰하지 않는 서비스를 internal에 붙이지 않는다.
  더 강하게 하려면 gateway↔radicale 사이에 공유 비밀 헤더를 두는 리버스 프록시를 넣는다 (필요해지면 새 ADR).
- 테스트: `dav/dav.test.ts`(경로/인증 파싱), `routes/accounts.integration.test.ts`(발급/폐기 재인증, 해시 저장, 헤더 위조 차단,
  메인 패스워드 거부, 잠금).
- DAVx⁵ 연결 방법은 `docs/dav.md`에 적는다 (T3.13).
