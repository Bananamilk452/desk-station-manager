# 041. kdeconnect 문자(SMS): 플러그인 허용 목록에 `kdeconnect_sms` 추가, 대화 읽기/보내기, 에이전트 `send_sms`

- 상태: 채택
- 날짜: 2026-12-06
- 관련: SPEC 7.13("문자, 원격 입력은 후순위"), TASK T8.12(문자 부분), ADR 040

## 배경

ADR 040은 플러그인을 배터리/클립보드/연락처/알림/핑/공유 6개로 제한했고, 문자와 원격 입력(T8.12)은 허용 목록을 넓히는 ADR을 따로 두기로 했다.
사용자가 문자 기능을 요청했다. 원격 입력은 이번 범위가 아니다.

## 조사 결과 (2026-12-06, kdeconnect-kde `v25.04.2`, 실제 데몬 + 가짜 폰으로 확인)

- 플러그인 `kdeconnect_sms`: 폰 → 데스크 `kdeconnect.sms.messages`, 데스크 → 폰 `kdeconnect.sms.request`(보내기), `request_conversations`(스레드마다 최근 문자), `request_conversation`(스레드 기록), `request_attachment`.
- D-Bus
  - 기기 객체(`/modules/kdeconnect/devices/<id>`)의 `org.kde.kdeconnect.device.conversations`(어댑터):
    `requestAllConversationThreads()`, `activeConversations() → av`, `requestConversation(x threadId, i start, i end)`,
    시그널 `conversationCreated(v)`, `conversationUpdated(v)`, `conversationLoaded(x, t)`.
  - `…/sms`의 `org.kde.kdeconnect.device.sms`: `sendSms(av addresses, s text, av attachmentUrls, x subID)`. 주소는 `ConversationAddress` 구조체 `(s)`의 variant.
  - 문자는 `ConversationMessage` 구조체 `(i event, s body, a(s) addresses, x date, i type, i read, x threadID, i uID, x subID, a(xsss) attachments)`.
    `type`은 안드로이드 값(1 받은 문자, 2 보낸 문자, 3~6 임시/보낼 편지함/실패/대기).
- 주의 1: `requestConversation`은 캐시의 문자마다 `conversationUpdated`를 **다시** 보낸다. 이것을 그대로 "새 문자" 이벤트로 넘기면, 화면 새로 고침 → 다시 읽기 → 이벤트가 끝없이 돈다(E2E에서 발견).
- 주의 2: kdeconnectd는 데몬이 떠 있는 동안 대화를 메모리에 기억한다. 폰에서 지운 대화는 데몬을 다시 시작할 때까지 목록에 남을 수 있다.
- 안드로이드는 받은 문자를 알림으로도 보낸다. 이미 `kdeconnect.phone` 알림 미러링으로 알림 센터에 뜬다.

## 결정

1. 이미지와 브리지의 플러그인 허용 목록에 `kdeconnect_sms`를 추가한다(7개). 첨부(MMS) 내려받기는 쓰지 않는다(텍스트만).
2. **브리지**: 시그널로 문자 캐시(기기 → 스레드 → 문자, 스레드당 500개)를 채우고, **처음 보거나 바뀐 문자만** `sms` 이벤트로 보낸다.
   `GET /devices/:id/sms`(대화 목록: 스레드마다 최근 문자, 최신순), `GET /devices/:id/sms/:thread?limit=`(오래된 순 최근 N개), `POST /devices/:id/sms`(`sendSms`).
   응답은 시그널이 잠잠해질 때까지(0.7초, 최대 4초) 기다렸다가 캐시에서 준다.
3. **gateway** `/api/kdeconnect/devices/:id/sms…`: 설정 `sms`(기본 켬)로 끌 수 있다. `sms` 이벤트는 대화마다 0.3초 묶어 브라우저에 알린다(알림 센터에는 따로 보내지 않는다. 폰 알림 미러링과 겹치지 않게).
   - 🔒 받는 사람은 전화번호 형식(숫자/`+`/공백/`-`/괄호, 숫자 3~20자리)만, 본문 1~2000자, 한 번에 10명까지.
   - 🔒 보내기는 감사 로그 `kdeconnect.sms.send`에 받는 사람과 길이만 남기고 **본문은 남기지 않는다**(인증번호 등). 본문은 서버에 저장하지 않는다(폰이 원본, 브리지는 메모리 캐시만).
   - 되돌릴 수 없는 동작이라(AGENTS 8항): 화면에서 **새 대화**(번호 직접 입력)는 확인 창("문자를 보낼까요? 요금이 들 수 있습니다")을 거친다.
     열린 대화의 답장은 메신저처럼 보내기 버튼이 확인이다(메일 보내기와 같은 수준).
4. **에이전트** `send_sms`: **external**(승인 + 본인 확인). 승인 카드에 받는 사람, 기기, 본문, 글자 수. 설정 `agentTools` 또는 `sms`를 끄면 없다.
   문자를 **읽는** 에이전트 도구는 넣지 않는다(인증번호 같은 민감 정보가 LLM에 들어가므로. 필요하면 별도 ADR에서 untrusted + 설정으로).
5. **화면**: 폰 연결 앱 "문자" 탭(문자 플러그인이 있는 기기만). 대화 목록(연락처 앱 조회로 이름 표시, 읽지 않음 표시), 대화 보기(말풍선), 답장, 새 문자.

## 결과

- 장점: 폰 없이도 데스크에서 문자를 읽고 보낸다. 에이전트가 문자를 보낼 때는 항상 사람이 확인한다.
- 단점: 데몬 메모리 캐시라 재시작 직후에는 대화를 폰에서 다시 받아 온다(목록이 몇 초 늦을 수 있다). MMS 첨부, 이중 SIM 선택(subID)은 지원하지 않는다.
- 다시 검토할 조건: 원격 입력(T8.12 나머지), MMS 첨부, 에이전트의 문자 읽기를 넣을 때.
