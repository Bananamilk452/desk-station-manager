# 023. 메일 동기화: ImapFlow 직접 구현 + Postgres 메타 + mail 볼륨 (R8), 모듈 SDK v4

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 5.2, 5.4, 7.6, TASK R8, T4.1~T4.4, T4.7, T4.11~T4.14, 사용자 결정 Q4, ADR 006, 012, 017, 018

## 배경

SPEC 7.6은 `mbsync`(isync)로 Maildir 복제본을 두는 것을 기준으로 하되, ImapFlow 직접 구현(IDLE, DB 저장)도 대안으로 두고 구현 전에 정하라고 한다.
사용자는 메일 상태 변경(읽음/별표/이동/삭제)을 **원본 서버에 반드시 양방향으로 반영**하기로 했다(Q4). 계정은 Gmail(OAuth), Outlook/Microsoft 365(OAuth),
일반 IMAP(앱 비밀번호)이다(Q2). OAuth 토큰은 gateway 코어가 갱신한다(ADR 017).

## 조사 (2026-12-03)

| 항목              | mbsync (isync 1.5)                                                                               | ImapFlow 2.12 (npm `imapflow`)                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 유지보수/라이선스 | C, GPL-2.0, 배포판 패키지                                                                        | MIT, Postal Systems(Nodemailer 저자), 2.12.2(2026-11-20), 자체 TypeScript 타입   |
| 양방향 플래그     | `Sync All`이면 플래그/삭제를 양쪽에 반영. 단, 실행할 때만(배치)                                  | 직접 구현. 변경은 즉시 `STORE`/`MOVE`/`EXPUNGE`로 보낸다                         |
| 실시간            | IDLE 없음. 주기 실행뿐                                                                           | IDLE, `exists`/`expunge`/`flags` 이벤트                                          |
| 증분              | 자체 상태 파일                                                                                   | `CONDSTORE`(`changedSince`), `QRESYNC`, UIDVALIDITY 노출                         |
| XOAUTH2           | cyrus-sasl-xoauth2 플러그인 + 토큰을 꺼내 주는 `PassCmd` 스크립트 필요(이미지에 C 플러그인 빌드) | `auth: { user, accessToken }` 한 줄. 토큰은 `ctx.accounts.getAccessToken`이 준다 |
| 결과 소비         | Maildir를 감시하고 다시 파싱해 DB/검색에 넣어야 한다 (복제본이 두 벌)                            | 받은 그대로 DB 메타 + 원문 파일로 저장                                           |
| 운영              | 별도 프로세스/컨테이너, 계정마다 설정 파일 생성, 실패 원인을 로그로만 앎                         | gateway 안의 작업(pg-boss)과 연결. 실패를 계정 상태/알림으로 바로 연결           |

GreenMail 2.1.16(테스트용 IMAP/SMTP 서버, Apache-2.0)은 `IDLE MOVE UIDPLUS AUTH=XOAUTH2`를 지원하고 `CONDSTORE`는 없다. 그래서 CONDSTORE 없는
서버 경로도 테스트할 수 있다.

## 결정

1. **ImapFlow로 직접 구현한다.** mbsync는 쓰지 않는다. 양방향 반영(Q4)은 "원본 서버 먼저, 성공하면 DB" 순서로 하고, 배치 동기화가 나중에 서버 상태로 수렴시킨다.
2. **저장**
   - 메타는 Postgres `mail_*` 테이블(SPEC 5.4): `mail_folders`(계정, 경로, special-use, UIDVALIDITY, 마지막 UID, HIGHESTMODSEQ, 읽지 않은 수),
     `mail_messages`(폴더, UID, Message-ID, 스레드 헤더, 주소/제목/날짜, 플래그, 첨부 여부, 미리보기, 원문 위치), `mail_identities`(ADR 025),
     `mail_drafts`. 모든 행에 `account_id`가 있고, `connected_accounts`가 지워지면 함께 지운다(FK cascade).
   - 원문(RFC 822)은 **mail 볼륨** `<DATA_DIR>/mail/<accountId>/<id 앞 2자>/<messageId>.eml`에 둔다(compose `mail-data`, 백업 대상).
     처음 열 때 또는 최신 메일의 미리보기를 만들 때 받는다(지연 다운로드). 25MB를 넘는 메일은 저장하지 않고 열 때마다 서버에서 받는다.
3. **동기화 알고리즘** (`mail.sync` 작업, 5분 cron + 수동 + IDLE 신호)
   - 폴더 목록(`LIST` + special-use)을 맞춘다. 없어진 폴더는 지운다. Gmail의 `\All`(전체보관함)과 `\Flagged`는 중복이라 동기화하지 않는다.
   - UIDVALIDITY가 바뀌면 그 폴더의 메타/원문을 버리고 다시 받는다.
   - 새 메일: `UID > 마지막 UID`의 envelope/flags/bodystructure/크기/헤더를 받는다. 처음에는 폴더마다 최신 `initialMessages`(기본 500)개만 받는다.
   - 플래그/삭제: 서버가 `CONDSTORE`면 `changedSince`, 아니면 동기화 범위의 `FLAGS`를 다시 받고 `UID SEARCH`로 사라진 UID를 지운다.
   - INBOX는 계정마다 연결 하나로 **IDLE**한다. `exists`/`expunge`/`flags`가 오면 그 폴더 동기화를 큐에 넣는다(`singletonKey`). 끊기면 지수 백오프로 다시 붙는다.
   - 새로 받은 INBOX 메일(읽지 않음)은 `mail.new` 알림을 보낸다(첫 동기화 제외, 계정별 묶음 tag).
4. **인증** (T4.7): IMAP 계정은 `ctx.accounts.getCredentials`의 패스워드(앱 비밀번호), Google은 `getAccessToken(id)`, Microsoft는
   `getAccessToken(id, { resource: "outlook" })`로 XOAUTH2. 서버가 인증을 거절하면 OAuth 계정은 `reportAuthFailure`(→ `accounts.reauth` 알림),
   IMAP 계정은 계정 상태만 오류로 둔다. 호스트는 Google `imap.gmail.com:993`/`smtp.gmail.com:465`, Microsoft `outlook.office365.com:993`/
   `smtp.office365.com:587`(STARTTLS). E2E에서만 `GOOGLE_IMAP`, `GOOGLE_SMTP`, `MICROSOFT_IMAP`, `MICROSOFT_SMTP`, `MAILGUN_API_BASE`,
   `MAILGUN_SMTP`(`tls|starttls|plain://host:port`)로 목 서버를 가리킨다.
5. **상태 변경** (T4.11, Q4): 읽음/별표는 `UID STORE`, 이동은 `UID MOVE`(없으면 COPY+삭제), 삭제는 휴지통으로 이동하고, 휴지통 안에서의 삭제만
   `\Deleted` + `UID EXPUNGE`(영구 삭제, 화면에서 확인을 거친다, SPEC 10절 8항). 서버가 실패하면 DB를 바꾸지 않고 오류를 돌려준다.
6. **외부 식별자** (T4.14): 메시지는 내부 UUID로만 가리킨다. 폴더 경로는 서버가 알려준 목록에 있는 값만 쓰고(제어 문자/1000자 초과 거부),
   UID는 양의 32비트 정수만, 첨부는 파싱 결과의 순번으로만 고른다. 주소/제목/파일 이름에서 CR/LF를 거부하거나 지운다.

**모듈 SDK v4** (매니페스트 계약 변경, ADR 006):

- `ctx.db`: 모듈이 **자기 테이블**(`<moduleId>_*`, `@desk/db/<moduleId>`에 정의, 마이그레이션은 `packages/db`에서 한곳으로 생성)에 쓰는 Drizzle 핸들.
  ADR 006/012의 "모듈은 DB에 직접 접근하지 않는다"를 "**코어 테이블에** 직접 접근하지 않는다"로 좁힌다. `modules/**`에서 `@desk/db`(루트)와
  `@desk/db/schema` import는 oxlint `no-restricted-imports`로 막는다(`scripts/lint-rules.test.ts`). 코어 테이블과는 `ctx.accounts` 등으로만 만난다.
- `ctx.accounts.endpoints().mail`: Google/Microsoft IMAP·SMTP, Mailgun API/SMTP 주소.
- `MODULE_SDK_API_VERSION` 4. v1~v3 모듈은 그대로 동작한다.

## 검토한 대안

- **mbsync + Maildir**: 위 표의 이유(IDLE 없음, XOAUTH2 플러그인 빌드, 복제본 이중화, 별도 프로세스). 플래그 반영이 배치라 "읽음"이 몇 분 늦게 원본에 간다.
- **메타를 모듈 kv에 저장**: 수만 건의 목록/정렬/페이지를 JSON 값으로 할 수 없다.
- **메일을 gateway 코어로**: 코어가 커진다. 메일은 계정 코어(ADR 017)를 쓰는 평범한 모듈이면 충분하다.

## 결과

- 테스트: `modules/mail/server/*.test.ts`. GreenMail(`TEST_IMAP_HOST`)과 Postgres(`TEST_DATABASE_URL`)가 있으면 동기화/플래그/이동/삭제/UIDVALIDITY/IDLE을
  실제 IMAP으로 확인한다. CI는 GreenMail 컨테이너를 띄운다.
- Gmail 라벨은 IMAP 폴더로만 보인다(한 메일이 여러 폴더에 나타날 수 있다). `X-GM-*` 확장은 쓰지 않는다.
- 첫 동기화 범위 밖의 오래된 메일은 보이지 않는다(설정 `initialMessages`로 늘린다). 5단계 검색 인덱서는 `mail_messages`와 원문 파일을 읽는다.
