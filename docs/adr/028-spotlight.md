# 028. 스포트라이트: 즉시 층 uFuzzy, mathjs, 자연어 일정 (R11), 접두사

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.8, TASK R11, T5.13~T5.22, ADR 026, 027

## 배경

SPEC 7.8: 단축키(`Ctrl+K`/`Alt+Space`, 설정에서 변경), 즉시 층(앱/설정/액션, uFuzzy), 서버 층(SSE, 디바운스, AbortController 취소),
접두사 `>` 액션 / `?` 에이전트 / `=` 계산(mathjs) / `!` 터미널(확인 필수) / `@` 연락처, 자연어 일정(chrono-node, 한국어는 자체 파서로 보완 `[확인 필요]`),
미리보기 패널, 최근/빈도 가중치.

## 조사 결과 (R11, 2026-12-03)

- **chrono-node** 최신 릴리스는 2.10.3(2026-10-12, MIT). 배포본(`dist/esm/locales`)의 로캘은 ar, de, en, es, fi, fr, id, it, ja, nl, pt, ru, sv, uk, vi, zh이고
  **한국어(ko)는 없다**. 저장소 main 브랜치에 `src/locales/ko`가 2026-10-31에 추가됐지만(커밋 "Add Korean (ko) locale") 아직 릴리스되지 않았다.
  미릴리스 코드를 git 의존성으로 쓰지 않는다.
- 따라서 한국어 표현은 자체 파서로 처리하고, chrono-node(en)는 영어/숫자 표현("tomorrow 3pm", "Dec 25 18:00")에만 쓴다.
- **uFuzzy** 1.0.19(MIT): 기본 정규식이 라틴 문자 전용이라 `unicode: true`와 `\p{L}` 분리 규칙을 준다(README의 비라틴 설정).
  띄어쓰기 없이 친 한국어(`새메일` → `새 메일 쓰기`)는 공백을 지운 haystack으로 한 번 더 찾는다.
- **mathjs** 15.3.0(Apache-2.0): 문서의 보안 권고대로 식 안에서 `import`, `createUnit`, `evaluate`, `parse`, `simplify`, `derivative`, `resolve`,
  `compile`, `chain`, `reviver`를 막는다. 번들이 커서 `=`를 처음 쓸 때 동적 import로 불러온다(별도 청크).

## 결정

1. **자연어 일정 파서**(`apps/web/src/shell/spotlight/nl-event.ts`): 한국어가 들어 있으면 자체 파서, 아니면 chrono-node(en).
   - 날짜: `YYYY년 M월 D일`, `YYYY-MM-DD`, `M월 D일`/`M/D`(지났으면 내년), `다음 달/이번 달 D일`, `N일/N주 후`, `(이번|다음|다다음) 주 X요일`,
     `X요일`(오늘 포함 다음 그날), `오늘/내일/낼/모레/글피`.
   - 시각: `오전/오후/아침/점심/저녁/밤/새벽` + `N시 (M분|반)`(숫자 또는 `한~열두`), `HH:MM`, `정오/자정`, `N시간/N분 후`, 때만 말하면 아침 8시·점심 12시·저녁 7시.
     오전/오후가 없으면 **1~6시는 오후**로 본다("3시 회의" → 15:00).
   - 시각이 없으면 종일 일정, 날짜 없이 시각만 말했는데 지났으면 내일. 시간 일정은 1시간. 남은 말(조사 `에/에는/부터/까지` 제거)이 제목, 없으면 "새 일정".
   - 일반 검색 결과 맨 위에 "일정 추가" 항목으로만 제안하고, Enter를 눌러야 기본 캘린더에 만든다(되돌릴 수 있는 쓰기라 별도 확인 창은 두지 않는다).
     시간대는 브라우저(소유자) 시간대.
2. **접두사**: `>` 매니페스트 `actions`(+ 셸 액션: 테마 전환, 로그아웃). `http` 액션은 `/api/`로 가는 것만 보여 주고 `confirm`이 있으면 확인 창.
   `@`는 `sources=contacts`로 서버 층만. `=`는 브라우저에서만 계산(서버로 보내지 않음)하고 Enter로 결과 복사.
   `!`는 **항상 확인 창**을 거친 뒤 `terminal` 앱에 넘긴다(7단계 T7.7에서 실행 연결, 지금은 안내만). `?`는 `agent` 앱에 넘긴다(6단계 T6.28, 지금은 안내만).
3. **즉시 층**: 앱, 설정 탭(검색 탭 포함), 액션을 uFuzzy + 초성(`@desk/search/chosung`)으로 찾는다. **서버 층**: 160ms 디바운스 후 fetch로 SSE를 읽고,
   입력이 바뀌면 AbortController로 끊는다. 소스 결과는 소스 순서대로 그룹으로 보이고 하이라이트(`\u0002…\u0003`)는 텍스트 노드로만 그린다(HTML을 쓰지 않는다).
4. **최근/빈도**: 고른 항목을 이 기기 localStorage에 남기고(최대 200개), `log2(1+횟수) × 0.5^(경과/7일)`로 가산점(최대 0.3)을 준다.
   빈 입력에는 최근 항목과 앱 목록을 보인다.
5. **단축키**: 기본 `ctrl+k`, `alt+space`. 설정 > 일반에서 `meta+k`, `ctrl+space`, `ctrl+shift+f` 중에서 고른다(shell 모듈 device 설정
   `spotlightHotkeys`). 입력 칸/편집기 안에서도 동작한다. 작업표시줄의 검색 버튼으로도 연다.
   웹 SDK `HostApi.spotlight`(`open`, `hotkeys`, `setHotkeys`)를 더한다 (모듈 SDK v5, ADR 027).
6. 뒤의 앱이 코드로 포커스를 가져가도(메일 작성기 등) 스포트라이트를 닫지 않는다. 바깥 클릭과 Esc로만 닫는다.

## 결과

- 테스트: `nl-event.test.ts`(한국어 20여 표현, 영어), `spotlight.test.ts`(접두사, mathjs 차단 함수, 빈도, uFuzzy/초성, SSE 조각 읽기), E2E `phase5.spec.ts`.
- 다시 검토할 조건: chrono-node가 ko 로캘을 릴리스하면 자체 파서를 줄이고 chrono-node ko로 옮길지 본다(테스트 표가 기준).
- `Alt+Space`는 Windows에서 브라우저 창 메뉴와 겹칠 수 있다. 그때는 `Ctrl+K`나 다른 단축키를 고른다.
