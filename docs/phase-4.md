# 4단계 정리: mail

완료 기준(TASK): 외부 계정 2개 이상을 통합 받은편지함으로 보고, Gmail 별칭(Mailgun) 발송을 검증한다.

실제 계정 대신 테스트 메일 서버(GreenMail 2.1.16)와 목 Gmail/Mailgun(`e2e/mock-google`)으로 검증했다 (SPEC 10절 8항, `infra/compose.e2e.yaml`).
실제 Gmail 별칭(Mailgun) 확인 절차는 [mail.md](mail.md#gmail-별칭mailgun-실제-계정-확인-절차-r9)에 있다.

## 확인 방법

| 기준                                                                                            | 자동 검증                                                                  | 화면 (`docs/screenshots/phase-4/`) |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------- |
| 외부 계정 2개(IMAP 앱 비밀번호 + Gmail OAuth XOAUTH2) → 통합 받은편지함, 계정별 보기            | `e2e/phase4.spec.ts` 1번, `mail.integration.test.ts` (T4.3/T4.12)          | `01`                               |
| HTML 정화, 원격 이미지 차단/프록시, 첨부, 휴지통 이동이 원본 서버(Trash)에 반영                 | `e2e/phase4.spec.ts` 2번, `sanitize.test.ts`, `proxy.test.ts`, 통합 테스트 | `02`                               |
| Gmail 별칭 가져오기 (`sendAs.list`, smtpMsa=Mailgun, 확인 대기 표시)                            | `e2e/phase4.spec.ts` 3번, 통합 테스트 (T4.15/T4.16)                        | `03`                               |
| 별칭으로 받은 메일에 답장 → From 자동 선택 → Gmail 경유 발송 → Mailgun 릴레이 + 보낸편지함 사본 | `e2e/phase4.spec.ts` 4번 (목 Gmail 로그 + GreenMail 메일함), 통합 테스트   | `04`~`06`                          |
| IDLE 수신 → `mail.new` 알림 (토스트/알림 센터)                                                  | `e2e/phase4.spec.ts` 5번, 통합 테스트 (IDLE)                               | `07`                               |
| 새 메일: 연락처 자동완성 → IMAP 계정 SMTP 발송 → 보낸편지함 APPEND                              | `e2e/phase4.spec.ts` 6번, 통합 테스트 (방식 B/C, 업로드/파일 볼륨 첨부)    | `08`                               |
| 다른 클라이언트의 읽음/삭제/새 메일, UIDVALIDITY 변경 반영                                      | `mail.integration.test.ts`                                                 | -                                  |
| 🔒 HTML 정화, 이미지 프록시 SSRF, 외부 식별자, 헤더 주입                                        | `sanitize.test.ts`, `proxy.test.ts`, `ids.test.ts`, `compose.test.ts`      | -                                  |
| 모듈은 코어 테이블을 import하지 못한다 (SDK v4)                                                 | `scripts/lint-rules.test.ts`                                               | -                                  |

통합 테스트는 GreenMail과 Postgres가 있을 때 돈다 (CI는 둘 다 띄운다):

```sh
docker run -d -p 3143:3143 -p 3025:3025 greenmail/standalone:2.1.16
TEST_IMAP_HOST=localhost TEST_DATABASE_URL=postgres://desk:desk@localhost:5432/desk pnpm test
```

E2E는 새로 설치된 스택에서 1 → 2 → 3 → 4단계 순서로 돌린다:

```sh
cd infra && DESK_SETUP_TOKEN=e2e-setup-token-0123456789abcdef docker compose -f compose.yaml -f compose.e2e.yaml up -d --wait
cd .. && E2E_SETUP_TOKEN=e2e-setup-token-0123456789abcdef pnpm test:e2e
```

## 구성 요약

- **동기화** (T4.1~T4.4, ADR 023): mbsync 대신 ImapFlow. 메타는 `mail_folders`/`mail_messages`(모든 행에 `account_id`, 계정 삭제 시 cascade),
  원문은 `mail-data` 볼륨. 폴더 목록 → UIDVALIDITY → 새 메일(첫 동기화는 폴더마다 최신 N통) → 플래그/삭제(CONDSTORE 또는 전체 FLAGS + UID SEARCH).
  받은편지함은 계정마다 IDLE 연결, 나머지는 5분 cron. 최신 메일 20통은 원문을 미리 받아 미리보기를 만든다.
- **모듈 SDK v4** (ADR 023): `ctx.db`(모듈 자기 테이블 `@desk/db/<moduleId>`), `ctx.accounts.endpoints().mail`. 코어 테이블 import는 lint로 막는다.
- **정화/렌더링** (T4.5, ADR 024): 서버 DOMPurify + jsdom, 원격 리소스 차단(img/srcset/background/CSS url/@import/image-set, CSS 이스케이프 우회 포함),
  cid → data URI, 허용 시 HMAC 서명 프록시(사설망/DNS 재바인딩/리디렉션/크기/형식 검사). iframe `sandbox`(스크립트 없음) + srcdoc CSP.
- **인증** (T4.7): IMAP 앱 비밀번호, Google/Microsoft XOAUTH2(`getAccessToken`, Outlook 리소스 토큰). 거절되면 `accounts.reauth` 알림.
- **상태 변경** (T4.11, Q4): 원본 서버 먼저(`UID STORE/MOVE/EXPUNGE`), 성공하면 DB. 휴지통 → 영구 삭제는 확인 단계.
- **발송** (T4.8~T4.10, T4.15~T4.20, ADR 025): `MailSender`(Gmail API / SMTP / Mailgun API), MailComposer로 MIME 한 번, B/C는 보낸편지함 APPEND 또는 BCC.
  Identity 관리(자동 기본 주소, Gmail 별칭 가져오기), 답장 시 받은 주소와 일치하는 Identity 자동 선택, Tiptap 에디터, 1.5초 디바운스 초안 저장,
  첨부(컴퓨터/파일 관리자 드래그, files 경로 검증 재사용)와 전달 시 원본 첨부, 연락처 자동완성(contacts 조회 API), 발송 확인 다이얼로그,
  감사 로그(`mail.send`)와 알림(`mail.send`).
- **화면** (T4.6, T4.12): 통합 받은편지함 + 계정별 폴더(특수 폴더는 한국어 이름), 가상화 목록(무한 스크롤), 검색/안 읽음 필터, 읽기 화면(답장/전체 답장/전달/
  읽지 않음/별표/이동/삭제), 알림 딥링크(`/app/mail?message=…`).
- **E2E 인프라**: `compose.e2e.yaml`에 GreenMail과 메일 주소 환경변수(`GOOGLE_IMAP` 등), 목 Gmail(`sendAs`, `messages.send`: 별칭이면 smtpMsa 릴레이 + SENT 사본)과
  목 Mailgun(`messages.mime`).

## 새 의존성

ADR 024(`dompurify` 3.5.0, `jsdom` 29.1.1, `mailparser` 3.15.1), ADR 025(`nodemailer` 10.6.2, `imapflow` 2.12.2, `@tiptap/*` 3.35.1)에
선택 이유와 버전을 적었다. 모두 정확한 버전으로 고정했다. 테스트용으로 GreenMail 2.1.16 이미지(Apache-2.0)를 쓴다.

## 남은 일 / 다음 단계로 넘긴 것

- **R9 실제 계정 확인**: 문서(Gmail API `sendAs.smtpMsa`)와 목 서버로 확인했다. 사용자의 테스트 Gmail로 [mail.md](mail.md)의 절차를 한 번 거쳐야 한다.
- Gmail 라벨(`X-GM-LABELS`)과 스레드 보기는 쓰지 않는다. 폴더(라벨)별로 보인다.
- 첫 동기화 범위 밖의 오래된 메일은 보이지 않는다 (설정으로 늘린다). 메일 본문 전문 검색은 5단계 Meilisearch 인덱서가 맡는다.
- 다른 계정 사이의 이동, 폴더 만들기/이름 바꾸기, 서버 Drafts 폴더 동기화는 범위 밖이다.
