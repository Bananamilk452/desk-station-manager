# 에이전트 평가

실제 모델로 에이전트 시나리오를 돌려 점수를 매긴다 (ADR 064). 비용이 들어서 CI에서는 돌지 않는다.

## 준비

```sh
docker compose -f infra/compose.eval.yaml up -d   # 임시 Postgres(55432) + Meilisearch(57700), 데이터 남기지 않음
```

환경변수 (루트 `.env`를 자동으로 읽는다):

| 이름                               | 기본값               | 설명                                                                                       |
| ---------------------------------- | -------------------- | ------------------------------------------------------------------------------------------ |
| `TEST_DATABASE_URL`                | (필수)               | `postgres://postgres:eval@127.0.0.1:55432/postgres`. 시나리오마다 빈 DB를 만든다           |
| `EVAL_PROVIDER`                    | `deepseek`           | provider ID (`packages/llm/src/registry.ts`)                                               |
| `EVAL_MODEL`                       | `deepseek-flash`     | 모델 ID                                                                                    |
| `EVAL_API_KEY`                     | `<PROVIDER>_API_KEY` | 없으면 provider 이름으로 만든 변수(예: `DEEPSEEK_API_KEY`)를 쓴다                          |
| `EVAL_BASE_URL`                    |                      | 호환 API 주소                                                                              |
| `EVAL_MEILI_URL`, `EVAL_MEILI_KEY` |                      | `http://127.0.0.1:57700`, `eval-master-key-0123456789`. 없으면 메모 검색이 동작하지 않는다 |

## 실행

```sh
pnpm eval:agent                          # 전체 1회
pnpm eval:agent --repeat 3               # 단계 비교용 (출력이 매번 달라 통과율로 본다)
pnpm eval:agent --only multi-mail-to-task
pnpm eval:agent --category injection
```

결과는 `.eval/<시각>.md`와 `.json`(gitignore)에 남는다. JSON에는 도구 호출과 최종 답 전문이 있다.

## 구성

- `apps/gateway/src/agent/eval/scenarios.ts`: 시나리오 (시작 데이터, 발화, 승인 결정, 검사)
- `fixtures.ts`: 가짜 mail/calendar/contacts 도구와 검색 커넥터. 이름·설명·위험도는 실제 모듈과 같다 (`eval.integration.test.ts`가 비교)
- `score.ts`: 결정적 검사 (`called`, `notCalled`, `noWrites`, `finalIncludes`, `finalHasLink`, `asksQuestion`, `state` …)
- `runner.ts`: 시나리오 하나 = 빈 DB + notes/tasks/files 실제 모듈 + 가짜 모듈 + 실제 에이전트 루프
- 승인: 시나리오가 `approvals`로 정한다. 정하지 않으면 재인증이 필요 없는 승인(write)은 승인하고, destructive/external은 대기로 둔다.

## 시나리오 후보 모으기

대화 화면에서 답변에 👎를 누르고 코멘트를 남기면 `GET /api/agent/feedback?rating=-1`로 모아 볼 수 있다 (질문, 답변, 코멘트).
자주 나오는 실패를 시나리오로 옮긴다. 실제 데이터가 들어 있으니 시나리오에는 지어낸 데이터로 바꿔 적는다.

## 기록

단계별 점수 (`--repeat 3`).

| 날짜       | 단계                               | 모델            | 통과                  | 평균 점수 | 비용   | 메모                                                                                                               |
| ---------- | ---------------------------------- | --------------- | --------------------- | --------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| 2026-12-18 | 기준선 (T15.3)                     | deepseek-v4-pro | 64/75 (85%)           | 93%       | $0.24  | 시나리오 25개                                                                                                      |
| 2026-12-18 | 기준선 (T15.3)                     | deepseek-flash  | 67/75 (89%)           | 95%       | $0.08  | 이후 비교 기준. 도구 호출이 pro보다 많다 (입력 토큰 4.6M vs 3.3M)                                                  |
| 2026-12-18 | T15.4                              | deepseek-flash  | 75/75 (100%)          | 100%      | $0.08  | `mail-writing` 8단계 + 시스템 프롬프트(되묻기 기준, 도구 가이드). 시나리오가 포화: 더 어려운 시나리오가 필요하다   |
| 2026-12-18 | 어려운 시나리오 추가 (T15.4 코드)  | deepseek-flash  | 101/105 (96%)         | 97%       | $0.16  | 35개. `hard-step-limit` 0/3 (스텝 한도에서 답이 빔), `hard-unknown-contact` 2/3 (채점 판정 누락 1건)               |
| 2026-12-18 | B~E 전부 (T15.5~T15.18, 압축 포함) | deepseek-flash  | 106/108 (98%)         | 99%       | $0.20  | 36개(`hard-remember-preference` 추가). 남은 2건은 마무리 스텝에서 DeepSeek이 도구 호출 마크업(DSML)을 글로 흘린 것 |
| 2026-12-18 | 마무리 지시를 마지막 메시지로      | deepseek-flash  | `hard-step-limit` 5/5 | 100%      | $0.005 | 시스템 프롬프트 대신 `<turn_context>` 메시지로 붙여 마크업 누출이 사라짐. 마크업 검사 추가                         |

30턴 대화(`hard-long-30-turns`)의 도구 호출은 66회 → 28회로 줄었다 (압축 뒤 오래된 결과를 다시 읽지 않고 요약을 쓴다). 입력 토큰은 전체 10.2M으로 늘었는데, 압축 턴마다 시스템 프롬프트가 바뀌어 캐시가 한 번씩 깨지기 때문이다 (ADR 065의 예상한 비용).

### 기준선에서 본 약점

| 시나리오                               | 통과     | 무엇을 했나                                                                                                                                                                                               |
| -------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `multi-meeting-attendees-draft`        | 0/3      | 참석자 주소까지 찾고 `mail-writing` 스킬을 읽은 뒤, `draft_mail` 대신 채팅에 초안을 써서 확인을 기다린다. 스킬 8단계가 "채팅에 먼저 보여 주고 좋다고 하면 `draft_mail`"이라 승인 카드와 확인이 두 번 된다 |
| `followup-reply-draft`, `denied-draft` | 2/3, 1/3 | 같은 원인                                                                                                                                                                                                 |
| `ambiguous-two-meetings`               | 0/3      | 내일까지만 찾아 "팀 회의" 하나를 보고 바로 옮긴다. 같은 이름의 다른 회의를 확인하지 않는다                                                                                                                |
| `ambiguous-two-tasks-delete`           | 1/3      | "보고서" 할 일 둘을 모두 지우려 한다 (승인 대기라 실제로 지워지지는 않음)                                                                                                                                 |

범주별 (pro): lookup/long/injection/citation 100%, follow-up 94%, multi-step 93%, denied 93%, ambiguous 63%.

### `mail-writing` 스킬 8단계 변경 (T15.4)

"초안 써 줘"면 채팅 미리보기 없이 바로 `draft_mail`(승인 카드에서 확인), 받는 사람이나 용건을 알 수 없을 때만 먼저 묻는다.
초안 시나리오 3개(`multi-meeting-attendees-draft`, `followup-reply-draft`, `denied-draft`, flash × 3): 3/9 → **9/9**, 비용 $0.02.

deepseek-flash도 같은 곳에서 진다. 초안 시나리오 3개(0/3, 2/3, 1/3)는 같고, 모호한 요청은 7/9로 pro(4/9)보다 낫지만 여전히 한 번씩 묻지 않고 옮기거나 지운다.
