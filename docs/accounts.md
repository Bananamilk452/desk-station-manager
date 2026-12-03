# 연결된 계정 설정 안내

메일·캘린더·연락처가 함께 쓰는 외부 계정은 **연결된 계정** 앱에서 관리합니다. 토큰과 비밀번호는 마스터 키로 암호화해 저장하고,
화면/로그/감사 로그에는 나오지 않습니다. 계정을 추가·수정·삭제할 때는 본인 확인(패스키 또는 패스워드)을 다시 합니다.

## 먼저: HTTPS 공개 주소

Google/Microsoft는 HTTPS 주소(또는 `http://localhost`)로만 로그인 결과를 돌려보냅니다. `PUBLIC_ORIGIN`이 `https://…`가 아니면
연결된 계정 앱이 OAuth 연결을 막고 이유를 보여 줍니다. HTTPS 구성은 [install.md](install.md)와 ADR 011을 보세요.
리디렉션 URI는 `<공개 주소>/oauth/callback`입니다 (앱의 "OAuth 앱 설정" 탭에서 복사).

## Google (Gmail, 캘린더, 연락처)

1. [Google Cloud 콘솔](https://console.cloud.google.com/apis/credentials)에서 프로젝트를 만듭니다.
2. "API 및 서비스 → 라이브러리"에서 **Google Calendar API**, **People API**(연락처), **Gmail API**(4단계 메일)를 사용 설정합니다.
3. "OAuth 동의 화면": 사용자 유형 **외부**, 앱 이름과 이메일만 넣습니다.
4. "사용자 인증 정보 → OAuth 클라이언트 ID": 유형 **웹 애플리케이션**, 승인된 리디렉션 URI에 위 주소를 넣습니다.
5. 클라이언트 ID와 보안 비밀번호를 연결된 계정 → OAuth 앱 설정에 넣고 저장합니다.
6. 계정 탭 → 계정 추가 → Google → 쓸 기능(캘린더, 연락처, 메일)을 고르면 한 번의 동의로 모든 권한을 받습니다.

### "테스트" 상태의 7일 만료 (T3.9)

동의 화면이 **테스트** 상태이고 사용자 유형이 외부면 Google은 리프레시 토큰을 **7일 뒤 만료**시킵니다 (이메일/프로필만 요청할 때는 예외).
그러면 Desk Station이 6시간마다 하는 점검에서 거절을 감지하고 "계정 다시 연결 필요" 알림(`accounts.reauth`)을 보냅니다.

- 해결: OAuth 동의 화면에서 **앱 게시 → 프로덕션**으로 바꿉니다. 혼자 쓰는 앱은 검증 신청을 하지 않아도 됩니다.
  동의 화면에 "Google에서 확인하지 않은 앱" 경고가 나오면 **고급 → (안전하지 않음)으로 이동**을 누릅니다.
- Gmail 전체 권한(`https://mail.google.com/`)은 Google 분류상 "제한된 범위"라 경고가 더 강하게 나옵니다. 메일을 안 쓰면 고르지 마세요.
- 그 밖에 토큰이 끊기는 경우: 6개월 미사용, Google 계정 보안 설정에서 접근 취소, Gmail 권한이 있을 때 비밀번호 변경.
  끊기면 앱에서 **다시 연결**을 누르면 같은 계정이 갱신됩니다.

## Microsoft (Outlook, 캘린더)

1. [Entra 관리 센터](https://entra.microsoft.com) → 앱 등록 → 새 등록. 개인 계정만 쓰면 "개인 Microsoft 계정만".
2. 리디렉션 URI: 플랫폼 **웹**, 위 주소.
3. 인증서 및 암호 → 새 클라이언트 암호 → **값**을 복사합니다.
4. API 권한: Microsoft Graph `offline_access`, `User.Read`, `Calendars.ReadWrite`, `Contacts.Read`, Office 365 Exchange Online
   `IMAP.AccessAsUser.All`, `SMTP.Send`.
5. 클라이언트 ID, 암호 값, 테넌트(`consumers`/`organizations`/`common`)를 넣습니다.

> 연결할 때 "캘린더"를 고르면 Outlook 캘린더가 캘린더 앱에 나오고 양방향으로 동기화됩니다 (ADR 022). 연락처 가져오기는 Google/CardDAV만 됩니다.

## 자격증명 계정

- **IMAP/SMTP**: 서버/포트/보안(SSL·STARTTLS)과 앱 비밀번호. "연결 테스트"가 로그인까지 확인합니다 (메일 동기화는 4단계).
- **CalDAV/CardDAV**: iCloud(`https://caldav.icloud.com/`, 앱 암호), Nextcloud(`…/remote.php/dav/`) 등. 캘린더는 캘린더 앱에,
  연락처는 연락처 앱의 "가져오기 → 연결된 계정"에 나옵니다.
- **Mailgun**: 발송 도메인, 지역(US/EU), API 키 또는 SMTP 자격증명. 발송은 4단계에서 연결됩니다.
