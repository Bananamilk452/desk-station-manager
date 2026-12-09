# 056. 자동화 웹훅 보내기: 등록한 대상, 무인 실행 예외, SSRF 방지

- 상태: 채택
- 날짜: 2026-12-09
- 관련: SPEC 7.20, TASK T12.21, ADR 050(자동화 정책), ADR 005(시크릿 암호화), ADR 024/031(SSRF 방지)

## 배경

"메일이 오면 Discord로 알려 줘" 같은 규칙을 원한다. 지금 자동화에는 받는 웹훅(`/api/hooks/:ruleId`)만 있고 밖으로 보내는 동작은 없다.

밖으로 데이터를 보내는 동작은 ADR 050 정책상 `external`이라 항상 승인 + 재인증을 받는다. 새 메일 트리거는 외부 콘텐츠라 그 실행은 오염 상태로 시작한다. 이대로면 메일이 올 때마다 승인 버튼을 눌러야 해서 무인 알림으로 쓸 수 없다.

`external`을 항상 승인하는 이유는 "외부 콘텐츠(프롬프트 주입)가 데이터를 공격자에게 빼내는 것"을 막으려는 데 있다. 공격자가 바꿀 수 있는 것이 **보낼 곳**이면 위험하고, 사용자가 정한 곳으로 가는 **내용**만 바뀐다면 알림과 위험이 같다.

## 조사 결과

- Discord 웹훅: `POST {url}` JSON `{content(2000자), embeds[{title(256), description(4096), url}], allowed_mentions}`. `allowed_mentions: {parse: []}`이면 본문 안의 `@everyone`/`@here`/역할/사용자 멘션이 울리지 않는다. URL 자체가 비밀(토큰 포함)이다.
- Slack Incoming Webhook: `POST {url}` JSON `{text}`. mrkdwn에서 `<!channel>`, `<@U…>`, `<url|글>`이 특수 문법이고 `&`, `<`, `>`를 `&amp;`, `&lt;`, `&gt;`로 바꾸면 글자로 나간다.
- Telegram Bot API: `POST https://api.telegram.org/bot<token>/sendMessage` JSON `{chat_id, text(4096자)}`. `parse_mode`를 주지 않으면 서식을 해석하지 않는다. 실패 응답의 `description`에는 토큰이 없다.
- 일반 JSON(ntfy, n8n, Home Assistant 등)은 임의 URL + 헤더(인증)가 필요하고, 집 LAN 주소(사설 IP, `.local`)가 흔하다.
- 기존 `web_fetch`(ADR 049 이후 에이전트 도구)는 DNS 결과를 검사한 뒤 그 주소로만 연결하는 방식으로 SSRF/DNS 재바인딩을 막는다. 같은 방식을 쓸 수 있다.

## 결정

### 보낼 곳(대상) 등록

- 자동화 앱 "보낼 곳" 탭에서 등록한다. 종류: Discord, Slack, Telegram, 일반 JSON.
- 이름/종류/URL/봇 토큰/chat ID/헤더를 JSON으로 묶어 `secrets`(`automation.destination:<id>`)에 마스터 키로 암호화해 둔다. 새 테이블을 만들지 않는다(대상 수가 적고 전부 비밀에 가깝다. 백업은 `secrets`와 함께 된다).
- **만들기/고치기는 재인증**, 지우기/테스트 보내기는 세션만. 모두 감사 로그(`automation.destination.*`)에 남기되 URL/토큰은 남기지 않고 가린 주소(`discord.com/api/webhooks/…`)만 쓴다.
- API 응답에도 가린 주소와 헤더 이름만 준다. 고칠 때 비밀 칸을 비우면 이전 값을 그대로 쓴다(같은 종류일 때만).
- 저장한 URL/토큰/헤더 값은 로그 가리기(`registerSecretValue`)에 등록한다.

### 동작 `automation.send_webhook` 과 무인 실행 예외 🔒

- 입력: 보낼 곳(대상 ID), 제목, 메시지, 링크, (일반 JSON만) 본문. 제목/메시지/본문에는 템플릿 변수를 쓸 수 있다. `/app/…` 링크는 공개 주소를 붙여 보낸다.
- **대상 ID는 변수로 쓸 수 없다.** 저장할 때(`{{` 포함이면 거부, 없는 대상이면 거부)와 실행할 때 모두 검사한다.
- 보낼 곳이 사용자가 재인증하고 등록한 곳으로 고정되므로 **알림과 같이 자동 실행**한다. 외부 콘텐츠를 읽은 실행도 같다. 카탈로그/단계 결과의 위험도는 알림처럼 `null`이다. 이것이 ADR 050 "external은 항상 승인"의 유일한 예외이고, `decideMode`는 바꾸지 않는다(도구가 아닌 코어 동작이다).
- 에이전트 도구로는 내놓지 않는다. 에이전트가 보낼 곳이나 내용을 고르는 경로가 없다.
- 드라이런은 미리보기만 만들고 보내지 않는다. 보낼 때마다 감사 로그(`automation.webhook.send`, 성공/실패, 상태 코드)를 남긴다. 실패하면 단계가 실패하고 기존 연속 실패 처리(ADR 050)를 따른다. 횟수는 규칙의 시간당 실행 한도가 막는다.

### 내용 주입 방지

- Discord: 항상 `allowed_mentions: {parse: []}`.
- Slack: 제목/메시지/링크를 mrkdwn 이스케이프.
- Telegram: `parse_mode` 없이 평문.
- 일반 JSON: 값은 JSON으로 인코딩되므로 구조를 깨지 못한다. 본문 64KB 상한.
- 길이는 서비스별 한도로 자른다(Discord 2000/4096, Telegram 4096, Slack 39000).

### SSRF 방지 🔒

- 기본은 공개 인터넷 https만. 대상에 **"사설망 허용"**을 켜면 LAN 대역(10/8, 172.16/12, 192.168/16, 100.64/10(Tailscale), fc00::/7)과 `.local`/`.lan`/`.home.arpa` 이름을 연다.
- 어떤 경우에도 막는 것: 루프백, 링크 로컬(169.254.169.254 메타데이터 포함), 0.0.0.0, `localhost`, `host.docker.internal`, compose 내부 서비스 이름, 점 없는 이름, URL 사용자 정보.
- http는 연결 주소가 LAN일 때만(공개 인터넷 평문 금지). Discord/Slack은 https만, Telegram은 `api.telegram.org` 고정.
- 연결할 때 DNS 결과 **전부**를 검사하고 그 주소로만 연결한다(DNS 재바인딩 방지). 리다이렉트는 따라가지 않고 실패로 본다. 응답 시간 10초, 응답 본문은 8KB까지만 읽는다.
- 저장된 값도 보낼 때마다 다시 검사한다(DB를 직접 고친 경우).
- 오류 메시지에 URL을 넣지 않는다(연결 오류는 코드만, HTTP 오류는 상태 + 안내).

## 결과

- 장점: "새 메일 → Discord" 같은 무인 알림이 된다. 보낼 곳은 재인증으로만 바뀌고 외부 콘텐츠가 고를 수 없다. 비밀(URL/토큰)이 응답/로그/감사 로그에 나오지 않는다.
- 단점: 사용자가 정한 내용 템플릿에 들어가는 외부 콘텐츠(메일 제목/본문 미리보기 등)는 승인 없이 등록한 곳으로 나간다. 그곳이 제3자 서비스(Discord 등)라는 점을 사용자가 알고 고른 것으로 본다. 대상 목록은 `secrets`를 모두 풀어 만들므로 대상이 아주 많아지면 느려진다.
- 테스트: `automation/outbound.test.ts`(SSRF), `automation/destinations.test.ts`(재인증, 비밀 비노출, 주입 방지), `routes/automation.integration.test.ts`(변수/없는 대상 거부, 오염 실행에서 자동 실행, 드라이런 무전송, 실패 시 URL 비노출).
- 다시 검토할 조건: 대상별 전송 한도나 재시도 큐가 필요해질 때, 에이전트에 보내기 도구를 열 필요가 생길 때(그때는 `external`로 승인 정책을 따른다).
