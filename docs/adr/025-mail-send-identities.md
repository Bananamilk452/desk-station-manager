# 025. 메일 발송: MailSender, 발신 신원(SendIdentity), Gmail 별칭 경유(방식 A, R9)

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.6, TASK R9, T4.8~T4.10, T4.15~T4.20, 사용자 결정 Q3, ADR 018, 023

## 배경

사용자는 Gmail "다른 주소로 보내기(Send mail as)"에 Mailgun SMTP를 연결해 쓰고 있고, 이 방식을 유지하기로 했다(Q3, 방식 A).
SPEC은 API/SMTP로 보낼 때도 Gmail이 별칭의 SMTP(Mailgun)로 내보내고 보낸편지함에 남기는지 확인하라고 한다(R9).

## 조사 (R9, 2026-12-03)

- Gmail API `users.settings.sendAs` 리소스: `smtpMsa`는 "이 별칭으로 **보내는 메일**에 쓸 외부 SMTP 릴레이. 비어 있으면 Gmail 서버가 직접 보낸다"
  ([문서](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs)). 웹 UI의 "Send mail as"와 같은 설정이다.
  따라서 **`users.messages.send`로 From을 등록된 별칭으로 지정하면 Gmail이 그 별칭의 `smtpMsa`(Mailgun)로 릴레이한다.**
  `verificationStatus`가 `accepted`가 아닌 별칭이나 등록되지 않은 From은 Gmail이 기본 주소로 바꿔 쓴다.
- `users.messages.send`로 보낸 메일은 사용자의 메일함에 `SENT` 라벨로 저장된다(IMAP에서는 `[Gmail]/보낸편지함`). 따라서 방식 A는 사본 저장이 필요 없다.
- `sendAs.list`의 허용 scope: `gmail.readonly`, `gmail.modify`, `gmail.settings.basic`, `https://mail.google.com/`. 메일 연결 때 이미 받는
  `https://mail.google.com/`(ADR 018)로 충분하다. 추가 scope는 필요 없다.
- **실제 계정 확인**: 개발 중에는 실제 계정을 쓰지 않으므로(SPEC 10절 8항) 목 Google(`e2e/mock-google`)이 위 문서의 동작(별칭이면 `smtpMsa`로 릴레이,
  `SENT` 사본, 미검증 별칭은 기본 주소로 대체)을 흉내 내고 E2E가 그것을 확인한다. 사용자의 테스트 Gmail 계정으로 하는 최종 확인 절차는
  `docs/mail.md`에 적었다. 실제 확인에서 다르게 동작하면 방식 B/C로 바꾸고 다시 묻는다(Q3 후속).

## 결정

1. **`MailSender` 인터페이스** 뒤에서만 보낸다: `send(raw MIME, envelope) → { messageId, savedToSent }`. 구현:
   - `gmail-api` (방식 A, Google 계정): `POST gmail/v1/users/me/messages/send`(`raw` base64url, 답장이면 `threadId`).
   - `smtp` (방식 B, IMAP 계정의 SMTP, Microsoft `smtp.office365.com`, Mailgun SMTP): Nodemailer SMTP 전송. XOAUTH2/패스워드.
   - `mailgun-api` (방식 C): `POST /v3/<domain>/messages.mime`(Basic `api:<key>`).
   - Microsoft/IMAP 계정의 기본 SMTP는 서버가 보낸편지함에 저장하지 않는 경우가 많으므로, B/C와 같이 사본 처리를 따른다.
2. **MIME은 Nodemailer `MailComposer`로 한 번만** 만든다. 같은 바이트를 보내고, 필요하면 IMAP `APPEND`(`\Seen`)로 보낸편지함에 넣는다.
   답장은 `In-Reply-To`/`References`, 전달은 원문 첨부를 다시 붙인다. 헤더 값의 CR/LF는 거부한다.
3. **`SendIdentity`** (`mail_identities`): 주소, 표시 이름, 서명(HTML), 수신 계정(`receiveAccountId`), `sendVia`(`{ kind, accountId }`),
   사본 처리(`sentCopy`: `append` | `bcc` | `none`, 방식 A는 항상 `none`). 계정이 연결되면 그 계정 주소의 기본 Identity를 자동으로 만든다.
   Google 계정은 "Gmail 별칭 가져오기"가 `sendAs.list`로 `accepted` 별칭을 방식 A Identity로 만든다.
4. **작성 화면**: From 드롭다운은 모든 계정의 모든 Identity. 답장/전달 시 원본의 To/Cc/Delivered-To 중 Identity 주소와 일치하는 것을 고르고,
   없으면 원본을 받은 계정의 기본 Identity를 고른다(T4.20).
5. **발송은 되돌릴 수 없는 동작**이다(SPEC 10절 8항): 화면에서 받는 사람 수와 From을 보여 주는 확인 단계를 거친다. 결과(성공/실패, 받는 사람 수,
   방식, 오류 요약)는 감사 로그(`mail.send`)와 알림(`mail.send`, 실패는 `error`)에 남긴다. 본문/주소 원문은 감사 로그에 넣지 않는다.
6. 초안은 DB(`mail_drafts`)에 자동 저장(디바운스 1.5초)한다. 서버의 Drafts 폴더에는 올리지 않는다(다른 클라이언트와의 동시 편집 충돌을 피한다).

## 의존성

| 패키지                                                                     | 버전   | 이유                                                                    |
| -------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------- |
| `nodemailer`                                                               | 10.6.2 | MIME 작성(`MailComposer`)과 SMTP(XOAUTH2 포함). MIT-0, 2026-11 릴리스   |
| `imapflow`                                                                 | 2.12.2 | ADR 023                                                                 |
| `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/pm`, `@tiptap/extensions` | 3.35.1 | SPEC 지정 작성 에디터. MIT, 2026-11 릴리스, StarterKit에 링크/밑줄 포함 |

## 결과

- 테스트: `compose.test.ts`(답장/전달 헤더, 인용, 서명, 헤더 주입 거부), `senders.test.ts`(Gmail API 요청 형식, Mailgun API, SMTP → GreenMail,
  보낸편지함 APPEND, 실패 시 감사/알림), E2E `e2e/phase4.spec.ts`(별칭 가져오기 → 방식 A 발송 → 목 Gmail이 `smtpMsa`로 릴레이한 메일이
  받는 사람 메일함에 도착, 보낸편지함 사본).
- 방식 A에서 별칭이 `pending`이면 Identity 화면에 경고를 보여 준다.
