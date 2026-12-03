# 메일 설정 안내

메일 앱은 연결된 계정의 메일을 **로컬 복제본(읽기) + 원본 서버 반영(상태 변경/발송)** 으로 다룬다 (SPEC 7.6, ADR 023~025).

## 계정 연결

| 계정                    | 연결 방법                                                                      | 받기                            | 보내기                                        |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------------------- | --------------------------------------------- |
| Gmail                   | 연결된 계정 → Google → **메일** 체크 (OAuth, `https://mail.google.com/`)       | `imap.gmail.com` XOAUTH2        | Gmail API `messages.send` (별칭 포함, 방식 A) |
| Outlook / Microsoft 365 | 연결된 계정 → Microsoft → **메일** 체크 (`IMAP.AccessAsUser.All`, `SMTP.Send`) | `outlook.office365.com` XOAUTH2 | `smtp.office365.com` STARTTLS XOAUTH2         |
| 그 밖의 IMAP            | 연결된 계정 → IMAP/SMTP (앱 비밀번호)                                          | 입력한 IMAP 서버                | 입력한 SMTP 서버 (+ 보낸편지함 사본 APPEND)   |
| Mailgun                 | 연결된 계정 → Mailgun (API 키 또는 SMTP)                                       | -                               | Identity에서 방식 B(SMTP)/C(API)로 고른다     |

- 이미 캘린더/연락처로 연결한 Google/Microsoft 계정은 **다시 연결**에서 메일을 체크하면 한 번의 동의로 권한이 더해진다.
- 처음에는 폴더마다 최신 500통을 받는다 (설정 → 메일 → 처음 받을 메일 수). 받은편지함은 IMAP IDLE로 바로 받고, 나머지 폴더는 5분마다 확인한다.
- 원문은 `mail-data` 볼륨, 목록/플래그는 Postgres에 있다. 둘 다 백업한다 ([install.md](install.md)).

## 읽기와 보안

- HTML 메일은 서버에서 DOMPurify로 정화하고 스크립트가 실행되지 않는 iframe에 보여 준다.
- **원격 이미지는 기본으로 막는다** (열람 추적 방지). "원격 이미지 보기"를 누르면 gateway가 대신 가져온다(이미지 프록시).
  메일 서버/내부망 주소는 가져오지 않는다.
- 읽음/별표/이동/삭제는 **원본 서버에 먼저 반영**하고, 실패하면 화면도 바뀌지 않는다. 휴지통에서의 삭제는 영구 삭제라 한 번 더 묻는다.

## 보내는 주소 (Identity)

메일 앱 → **보내는 주소 관리**. 보내기 기능이 있는 계정을 연결하면 그 계정 주소가 자동으로 생긴다.

| 방식                          | 언제                                                            | 보낸편지함                        |
| ----------------------------- | --------------------------------------------------------------- | --------------------------------- |
| A. Gmail 경유 (`gmail-alias`) | Gmail "다른 주소로 보내기"에 등록한 별칭 (Mailgun SMTP 연결 등) | Gmail이 남긴다                    |
| B. SMTP                       | IMAP 계정의 SMTP, Outlook, Mailgun SMTP                         | 사본 저장(APPEND) 또는 나에게 BCC |
| C. Mailgun API                | 발송 로그/추적이 필요할 때                                      | 사본 저장(APPEND) 또는 나에게 BCC |

- **Gmail 별칭 가져오기**는 Gmail의 `sendAs` 목록을 읽어 방식 A Identity를 만든다. "Gmail 확인 대기" 표시가 있는 별칭은 Gmail 설정에서
  확인 메일을 처리해야 쓸 수 있다 (확인 전에는 Gmail이 From을 기본 주소로 바꾼다).
- 답장/전달할 때는 원본을 받은 주소(받는 사람/참조/Delivered-To)와 같은 Identity가 자동으로 골라진다.
- 보내기 전에 보내는 주소, 방식, 받는 사람 수를 확인한다. 결과는 감사 로그(`mail.send`)와 알림에 남는다.

## Gmail 별칭(Mailgun) 실제 계정 확인 절차 (R9)

개발/CI에서는 목 Gmail로 확인했다 ([ADR 025](adr/025-mail-send-identities.md)). 실제 계정으로는 **테스트용 Gmail 계정**으로 한 번 확인한다.

1. 테스트 Gmail → 설정 → 계정 → "다른 주소에서 메일 보내기"에 Mailgun 도메인 주소를 추가하고 SMTP `smtp.mailgun.org:587`(TLS)와
   Mailgun SMTP 자격증명을 넣은 뒤 확인 메일을 처리한다.
2. Desk Station에서 그 Gmail을 메일 권한으로 연결하고, 보내는 주소 관리 → Gmail 별칭 가져오기.
3. 별칭 Identity로 다른 주소(예: 개인 메일)에 메일을 보낸다.
4. 확인할 것:
   - 받은 메일의 `From`이 별칭 주소이고, 헤더 `Received`/`DKIM-Signature`가 Mailgun(`mailgun.org`, 별칭 도메인 서명)을 거쳤는지.
   - Mailgun 대시보드 → Logs에 그 메일이 "Accepted/Delivered"로 남았는지.
   - Gmail 웹의 보낸편지함에 사본이 있는지 (Desk Station 보낸편지함 폴더에도 다음 동기화에 보인다).
5. 다르게 동작하면(예: Gmail 서버가 직접 보내거나 사본이 없음) 그 Identity를 방식 B/C로 바꾸고 결과를 `docs/decisions.md`에 적는다.

## 문제 해결

- 계정 옆에 ⚠ 표시: 폴더 동기화 오류. 마우스를 올리면 메시지가 보인다. OAuth 계정이 "재연결"이면 연결된 계정 앱에서 다시 연결한다.
- Gmail에서 일부 메일이 두 번 보이면: Gmail 라벨은 IMAP 폴더로 보이므로 여러 라벨이 붙은 메일은 폴더마다 보인다. 전체보관함/별표 폴더는 동기화하지 않는다.
