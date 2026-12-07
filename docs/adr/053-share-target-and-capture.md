# 053. PWA 공유 타깃(Service Worker 보관)과 빠른 메모(`/api/capture`, API 토큰)

- 상태: 채택
- 날짜: 2026-12-07
- 관련: SPEC 5.1, 6.4, 7.15.2, TASK T13.8~T13.14, R25, Q8, ADR 042(PWA), ADR 048(공유 링크), ADR 052

## 배경

폰의 "공유"로 링크/텍스트/이미지를 노트, 파일, 할 일, 에이전트에 저장하고(안드로이드), iOS는 단축어로 메모를 보낸다. Q8 답변(2026-12-07): **안드로이드와 iOS 둘 다** 쓴다. 두 경로를 같은 비중으로 구현하고 검증한다.

## 조사 결과 (R25, 2026-12-07)

- Web Share Target(`share_target`, POST + multipart + files)은 MDN browser-compat-data 기준 Chrome Android 76+, Chrome 89+(데스크톱은 설치형 PWA, 주로 ChromeOS), Edge/Opera/Samsung Internet(Chromium) 지원. **Firefox(Android 포함)와 Safari/iOS는 지원하지 않는다**(Firefox Android는 파싱만, WebKit 버그 194593). 출처: <https://github.com/mdn/browser-compat-data/blob/main/manifests/webapp/share_target.json>, <https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target>
- 설치한 PWA만 공유 대상이 된다. POST는 Service Worker `fetch`에서 가로채 `303`으로 넘기는 것이 권장 방식이다(MDN 예제).
- `SameSite=Strict` 세션 쿠키: 공유는 OS가 시작한 최상위 POST 이동이라 쿠키가 붙는다고 기대할 수 없다(브라우저마다 다르다고 보고 기대하지 않는다). **Service Worker가 요청을 받아 IndexedDB에 넣으므로 이 요청에는 쿠키가 필요 없다.** 이어지는 `/share` 화면은 같은 출처 페이지이고 그 안의 `fetch`는 site-for-cookies가 같아 Strict 쿠키가 붙는다. 로그인이 안 되어 있으면 `/login?redirect=/share`로 갔다가 돌아오고 보관 내용은 그대로 있다.
- Service Worker가 아직 없거나(첫 실행) 업데이트 직후 옛 Service Worker가 제어 중이면 POST가 서버까지 온다.
- iOS 단축어 "URL의 콘텐츠 가져오기"는 방법(POST), 헤더, 요청 본문(JSON 또는 양식(form, 파일 포함))을 고를 수 있다. Origin 헤더는 보내지 않는다.

## 결정

### 공유 타깃 (안드로이드)

1. 웹 앱 매니페스트 `share_target`: `action=/share-target`, `POST`, `multipart/form-data`, `title`/`text`/`url`/`files`(`image/*`, `video/*`, `audio/*`, `text/*`, `application/pdf`, `*/*`).
2. **Service Worker가 가로챈다**(개발 서버에서도). 폼을 읽어 IndexedDB `desk-share`/`pending`/`current` 하나에 넣고 `303 /share?received=<id>`. 서버에는 쓰지 않는다. 새 공유는 이전 보관 내용을 바꾼다. 텍스트 10만 자, 파일 20개까지.
3. 보관 내용은 저장하거나 취소하면 지우고, 1시간이 지나면 `/share` 화면과 Service Worker(activate)가 지운다.
4. Service Worker 없이 서버에 온 POST(`/share-target`)는 **저장하지 않고** `303 /share?status=no-sw`로 보낸다(안내: 앱을 한 번 연 뒤 다시 공유).
5. `/share` 화면(셸 밖, 로그인 필요): 미리보기, 저장 위치(매니페스트 `shareTargets` ∩ 저장 핸들러, `GET /api/share-targets`), 위치별 옵션(웹 모듈 `shareOptions`), 저장(`POST /api/share-targets/:id`, multipart, 세션 + Origin 검사). 최근 선택(위치 + 위치별 옵션, 에이전트 요청 문구는 빼고)은 기기별 설정 `share-target`에 둔다.
6. 저장 API 🔒: `Content-Length`로 먼저 막고(파일 위치는 `maxBytes × maxCount`(최대 200MB) + 1MB, 텍스트 위치는 1MB), 실제 크기를 다시 센다. 받지 않는 형식은 빼고(`skipped`로 알림) 크기/개수를 넘으면 거부. http(s)가 아닌 링크(`javascript:` 등)는 링크로 만들지 않고 텍스트로 옮긴다. 제어 문자 제거, NFC. 옵션은 핸들러 zod로 검증. 핸들러의 시스템 오류(errno)는 디스크 경로가 보이지 않게 일반 메시지로 바꾼다. 감사 로그 `share.save`(내용 대신 개수/크기).
7. 저장 핸들러:
   - `files.save`: 폴더를 `resolveSafePath`로 검증(볼륨 밖, `.desk`, 루트 밖 링크 거부)하고 없으면 만든 뒤 다시 확인. 이름은 `validateNewName`, 실패하면 금지 문자를 바꾸고 그래도 안 되면 시각으로 짓는다. 같은 이름은 `이름 (2).ext`(덮어쓰지 않음, `wx`). 텍스트/링크만 오면 `.md` 하나.
   - `notes.note`: 새 메모(제목 → 텍스트 첫 줄 → 링크 호스트, 겹치면 번호) 또는 덧붙이기(시각 제목 아래 붙임, 버전 기록 전/후). 이미지는 첨부 폴더에 저장하고 `![[이름]]`.
   - `tasks.task`: 제목은 공유 제목 → 텍스트 첫 줄 → 링크, 나머지는 메모. 프로젝트 ID 또는 이름(없으면 만든다).
   - `agent.chat`(코어): 공유 내용을 `<untrusted_content source="share">`로 감싸고(태그 흉내 무력화) run을 **오염(tainted)으로 시작**한다. external 도구는 사용자가 위험도를 낮췄어도 승인 + 재인증. 사용자가 `/share`에서 쓴 요청 문구만 감싸지 않는다. 첨부는 `/Inbox/에이전트 첨부`에 저장하고 경로만 알린다. `via=capture`면 거부.
8. **링크 제목 가져오기는 하지 않는다**(SPEC 7.15.2가 허용한 선택). 서버가 외부 URL에 요청을 보내는 경로를 새로 만들지 않는다.

### 빠른 메모 (iOS 단축어) 🔒

1. `api_tokens` 테이블(0010): 이름, `token_hash`(SHA-256, unique), `prefix`(`dsk_cap_` + 4자), `scope`(**`capture`만**, DB CHECK 제약), 만든/마지막 사용 시각과 IP, 폐기 시각. 토큰은 `dsk_cap_` + base64url(32바이트).
2. 발급 `POST /api/tokens`: 세션 + 최근 재인증. 원문은 응답에서 한 번만, 감사 로그에는 앞부분만(`api_token.create`). 폐기 `DELETE /api/tokens/:id`는 노출을 줄이는 쪽이라 재인증 없이(공유 링크와 같다). 활성 토큰 50개까지. 에이전트 도구/자동화/모듈 ctx에는 같은 경로가 없다.
3. `POST /api/capture`: 공개 경로 예외(SPEC 5.1). 웹훅과 같이 세션/Origin 미들웨어 앞에 둔다.
   - `Authorization: Bearer`만 본다(세션 쿠키 무시). 형식이 틀리면 DB를 보지 않는다. 해시로 찾은 뒤 상수 시간 비교, 폐기/범위 확인, 마지막 사용 기록.
   - 이 토큰으로 다른 API는 부를 수 없다: `setupAndAuth`는 세션만 받는다(테스트로 확인).
   - 입력(zod, `strict`): `kind`(`note` | `task` | `file`), `title?`, `text?`, `url?`. JSON 또는 multipart(같은 필드 + `file` 하나).
   - 저장: note → 받은 메모(`capture.noteInbox`, 기본 `/Inbox/빠른 메모.md`)에 덧붙이기, task → "받은 할 일" 프로젝트, file → 지정 폴더(기본 `/Inbox`). 공유 타깃 핸들러를 그대로 쓴다. **에이전트는 시작하지 않는다**(`agent.chat`은 매핑에 없고 핸들러도 `capture`를 거부).
   - rate limit: IP/토큰당 분당 30회. 인증 실패는 IP 단위 지수 백오프(5회까지 무료, 2초부터 최대 15분), 5회/20회째 감사 로그. 응답에 `WWW-Authenticate`.
   - **허용 대역은 빠른 메모 전용**(`capture.ipAllowlist`, 기본 사설망). 데이터망에서 쓰려면 넓히거나 리버스 프록시에서 이 경로만 연다.
   - 파일 크기 상한 `capture.maxFileMb`(기본 25MB)와 위치의 `maxBytes` 중 작은 값. 감사 로그 `capture.save`에 토큰 ID/앞부분.
4. 설정 > 빠른 메모·공유: 토큰 발급/폐기, 안드로이드 공유 안내, iOS 단축어 만드는 법과 예시 요청(curl), 받는 위치/허용 대역.

## 결과

- 장점: 공유 POST가 서버의 쓰기 경로가 되지 않는다(로그인한 사람이 고른 뒤에만 저장). 토큰은 빠른 메모 세 가지 저장만 할 수 있다.
- 단점: Firefox/iOS Safari는 공유 대상이 될 수 없다(iOS는 단축어로 대신). 옛 Service Worker가 제어하는 동안 공유는 안내 화면으로 간다.
- 실제 폰(안드로이드 공유 시트, iOS 단축어)으로 하는 최종 확인 절차는 `docs/phase-13.md`에 적었다. E2E는 같은 multipart POST를 페이지에서 보내 Service Worker 경로를 확인한다.
- 다시 검토할 조건: Safari가 `share_target`을 지원하면 iOS도 공유 타깃으로. 토큰 범위를 늘릴 일이 생기면 새 ADR.
