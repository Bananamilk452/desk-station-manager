# 6단계 정리: llm 코어 + agent + 승인 흐름 (+ 쓰기 도구, 문서, 스킬, MCP, 메모리)

완료 기준(TASK): provider 연결/비용 대시보드, 완료/승인 알림 수신, 승인 없이 쓰기/외부 도구 실행 불가.
메일 초안 → 승인 + 재인증 발송, Office/PDF 읽기·생성·수정(docrunner), 스킬 로드, 원격 MCP 도구 호출(승인), 메모리 recall/자동 저장이 동작한다.

- LLM provider/usage/단가: [ADR 034](adr/034-llm-providers-usage-pricing.md) (R12, R13)
- 에이전트 실행 구조/승인/모듈 SDK v6 추가 필드: [ADR 035](adr/035-agent-runtime-and-approvals.md)
- Hindsight 확인과 통합: [ADR 036](adr/036-hindsight-integration-confirmed.md) (R19, ADR 032 보완)
- docrunner 구현: [ADR 037](adr/037-docrunner-implementation.md) (R18, R20, ADR 033 보완)
- 설계(이전 PR): ADR 029(쓰기 도구, SDK v6), 030(스킬), 031(MCP), 032(메모리), 033(docrunner)

## 확인 방법

| 기준                                                                                      | 자동 검증                                                                                           | 화면 (`docs/screenshots/phase-6/`) |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------- |
| OpenAI 호환 provider 연결(재인증), 키 비노출, 연결 테스트, 모델 목록, 용도별 기본 모델    | `e2e/phase6.spec.ts` 1번, `llm-agent.integration.test.ts`, `packages/llm/src/llm.test.ts`           | `01`, `02`                         |
| 키워드 RAG: `search` 도구 → 출처 딥링크 답변, 외부 콘텐츠 표시, 완료 알림                 | E2E 2번, `agent.integration.test.ts`                                                                | `03`                               |
| 🔒 write 도구는 승인 전 미실행, 승인 카드(diff), 승인 알림 액션                           | E2E 3번, `agent.integration.test.ts`(write/거부/알림 액션)                                          | `04`                               |
| 🔒 메일 초안(승인) → `send_mail(draftId)`은 승인 + 재인증, 알림으로는 거부만, 해시 고정   | E2E 4번, `agent.integration.test.ts`(external, 해시 변경 시 미실행, 인젝션이 시킨 발송도 승인 대기) | `05`                               |
| 스킬: 번들 9개, `/mail-writing` 지정, 출처/라이선스 표시                                  | E2E 4·5번, `skills.test.ts`(사양/우선순위/경로 탈출/링크 거부/번들 로드)                            | `06`                               |
| 🔒 원격 MCP: 등록(재인증, URL 검사) → 도구 고정 승인 → 호출 승인 + 재인증 → rug pull 차단 | E2E 6번, `llm-agent.integration.test.ts`(MCP)                                                       | `07`                               |
| Office/PDF: 마크다운 → PDF(승인, docrunner) → `pdf_read`로 한글 되읽기                    | E2E 7번, `docs-tools.test.ts`, docrunner pytest 194개(CI)                                           | `08`                               |
| 메모리: `remember` → 메모리 탭, 자동 저장(retain), 다음 run recall, 비용 `memory` 용도    | E2E 8번(실제 Hindsight 1.3.1 + 목 LLM), `llm-agent.integration.test.ts`(memory), `memory.test.ts`   | `09`                               |
| 스포트라이트 `?질문` → 에이전트 대화 바로 시작                                            | E2E 9번                                                                                             | -                                  |
| 비용 대시보드: 용도/모델/run별 합계, 단가 미설정 호출, 월 예산                            | E2E 10번, `llm-agent.integration.test.ts`, `agent.integration.test.ts`(예산 차단, 80/100% 알림)     | `10`                               |
| 🔒 내부 LLM 프록시: 토큰(상수 시간), 허용 컨테이너, 요청 검증, json 모드, 예산 429        | `proxy.test.ts`                                                                                     | -                                  |
| 🔒 에이전트 쓰기 금지 경로(`/.agent/`, `.desk`), 링크 우회                                | `agent-path.test.ts`                                                                                | -                                  |
| 🔒 정책/인젝션 래핑 단위 테스트                                                           | `policy.test.ts`                                                                                    | -                                  |

통합 테스트(DB): `TEST_DATABASE_URL=postgres://desk:desk@localhost:5432/desk pnpm test`.

E2E는 새로 설치된 스택에서 1 → 6단계 순서로 돌린다. 메모리 테스트는 `--profile memory`일 때만 돈다(아니면 건너뜀):

```sh
cd infra && DESK_SETUP_TOKEN=e2e-setup-token-0123456789abcdef docker compose -f compose.yaml -f compose.e2e.yaml --profile memory up -d --wait
cd .. && E2E_SETUP_TOKEN=e2e-setup-token-0123456789abcdef pnpm test:e2e
```

LLM은 `e2e/mock-llm`(OpenAI 호환, 키워드별로 정해진 도구 호출, MCP 서버, Hindsight 추출 응답)이다. 실제 LLM/계정은 쓰지 않는다(SPEC 10절 8항).

## 구성 요약

- **packages/llm** (T6.1~T6.8): provider 레지스트리(공식 21 + OpenAI 호환 + OpenRouter/Ollama), `apiKey`/`baseURL` 항상 명시(환경변수 대체 차단),
  모델 목록 조회(zod), 사용량 미들웨어(스텝마다 1회, 중단/실패도 기록), 예산 가드, 비용(단가 없으면 null), models.dev 단가 스냅샷, `@desk/llm/mcp`.
  `ai`/`@ai-sdk/*`/커뮤니티 provider는 이 패키지 밖에서 import하면 lint가 실패한다.
- **gateway llm** (T6.4~T6.14): `/api/llm`(provider/모델/단가/설정/사용량), `getModel(purpose, { runId })`, 80/100% 알림(`llm.budget`, 달마다 한 번),
  차단 옵션, 내부 LLM 프록시(`:8090`, memory 네트워크, Hindsight 전용).
- **gateway agent** (T6.15~T6.28, ADR 035): run = 대화, pg-boss 작업, SSE 스트리밍(텍스트 80ms 묶음), 중지/재개/이어 말하기, 스텝/시간/토큰/MCP 호출 제한,
  AI SDK 내장 승인 + 서버 재확인(상태·관문·미리보기 해시), 알림 승인(write만), `<untrusted_content>` 래핑과 태그 무력화, 감사 로그.
- **모듈 SDK v6** (T6.29): `preview`, `untrusted`, `riskFor`, `userFields`, `agentSkills`, `ctx.llm`, `ctx.docs`, `AgentToolContext.runId/userInput`.
- **쓰기 도구** (T6.30~T6.33): mail(`get_mail`, `draft_mail`, `send_mail`), notes(`read_note`, `create_note`, `update_note`), files(`list_files`, `read_file`),
  calendar(`list_events`, `create_event`, `update_event`, `delete_event`). 에이전트 쓰기는 `/.agent/`·`.desk` 금지(`resolveSafePath({ agentWrite })`).
- **docrunner** (T6.34, T6.35, T6.56~T6.61, ADR 037): Hermes 스크립트 30개 도구 + `office_convert`, 계약 `tools.json`을 zod로 바꿔 검증,
  새 파일은 `이름 (2)`, 원본 교체는 destructive(휴지통), `pdf_secure` 비밀번호는 승인 카드 입력, `create_document`(md/docx/pdf), notes 내보내기.
- **스킬** (T6.36~T6.40): agentskills.io 로더(사용자 > 모듈 > 번들), `load_skill`/`read_skill_file`, `/스킬` 지정, zip 가져오기(재인증, 기본 꺼짐),
  번들 9개(Hermes 이식 7 + `mail-writing`, `document-writing`).
- **MCP** (T6.41~T6.44): 원격 Streamable HTTP/SSE, URL 검사, 헤더 값 암호화, 도구 고정 해시와 변경 알림(`agent.mcp_changed`), 도구별 on/off·위험도(재인증).
- **메모리** (T6.46~T6.55, ADR 036): Hindsight 1.3.1(API 키 + memory 네트워크), Memory Defense redact 확인, run 시작 recall(`<memory>`, 사실/observation 중복 제거,
  `tainted` 태그 → run 오염), run 끝 자동 retain(작업 큐), `recall_memory`/`reflect_memory`/`remember`(삭제 도구 없음), 메모리 탭(목록/검색/삭제/전체 삭제(재인증)/내보내기/설정).
- **화면**: 에이전트 앱(대화/승인 카드/스킬/MCP/메모리/도구), LLM 설정 앱(Provider/모델/단가/비용), 설치 마법사 LLM 안내(T6.14), 스포트라이트 `?`(T6.28), notes 내보내기 메뉴.

## 프롬프트 캐시

- 시스템 프롬프트는 run 안에서 바뀌지 않는다(스킬 목록은 run 시작 시 고정). 현재 시각과 recall한 메모리는 턴마다 사용자 메시지 앞의
  `<turn_context>`로 붙여 대화 기록에 저장한다. 그래서 같은 턴의 다음 스텝과 다음 턴에서 시스템 프롬프트 + 도구 정의 + 이전 기록이 같은 앞부분으로 남는다.
- OpenAI/DeepSeek/Gemini/xAI 등은 자동 prefix 캐시다. Anthropic 계열은 `promptCacheMiddleware`(`packages/llm/src/cache.ts`)가
  마지막 system 메시지와 마지막 메시지에 `cacheControl` 중단점을 단다. 캐시 읽기/쓰기 토큰은 `llm_usage`에 기록되고 비용에 반영된다.
- 실제 API 확인 (DeepSeek `deepseek-flash`, 2026-12-03, E2E 스택 데이터): RAG → 이어 묻기 → 메모 만들기(승인) → `/mail-writing` 초안(승인) → PDF 생성(승인)이 모두 동작했다.
  - 같은 턴 안의 스텝: 입력의 97~99%가 캐시에서 읽혔다(예: 26,960 중 26,240). 새 run도 시스템 프롬프트와 도구 정의(약 25k 토큰)가 캐시에 맞았다.
  - 다음 턴: 시스템 프롬프트와 도구 정의까지만 맞았다. DeepSeek은 지난 턴의 추론 내용(reasoning)을 다시 보내지 않으므로, 첫 assistant 메시지부터 앞부분이 달라진다(provider 특성).
  - 메모리(Hindsight → 내부 프록시 → DeepSeek): 한국어 사실/observation 추출이 정상이었다. 전체 비용은 약 0.05달러였다.
- 도구 정의만 약 25k 토큰이다(문서 도구 30개 포함). 캐시로 비용은 작지만, 도구를 필요할 때만 싣는 방식은 후속 과제로 둔다.

## 새 의존성/이미지

| 패키지/이미지                                                               | 버전       | 라이선스    | 이유                                                     |
| --------------------------------------------------------------------------- | ---------- | ----------- | -------------------------------------------------------- |
| `ai`                                                                        | 7.0.188    | Apache-2.0  | SPEC 지정 (AI SDK). 2026-12-02 릴리스                    |
| `@ai-sdk/*` provider 21개, `@ai-sdk/provider(-utils)`, `@ai-sdk/mcp`        | ADR 034 표 | Apache-2.0  | SPEC 7.9 "가능한 한 전부". 같은 릴리스 라인, 정확히 고정 |
| `@openrouter/ai-sdk-provider`                                               | 3.1.0      | Apache-2.0  | 커뮤니티 provider (V4 스펙)                              |
| `ollama-ai-provider-v2`                                                     | 4.1.0      | Apache-2.0  | 커뮤니티 provider (V4 스펙, 의존성이 `@ai-sdk/*`뿐)      |
| `yaml` (gateway, files)                                                     | 2.9.1      | ISC         | SKILL.md/프론트매터 (이미 `@desk/markdown`이 쓰는 버전)  |
| `ghcr.io/vectorize-io/hindsight-api`                                        | 1.3.1      | MIT         | 장기 메모리 (ADR 032/036), API 전용 이미지               |
| `pgvector/pgvector`                                                         | 0.8.7-pg18 | PostgreSQL  | Hindsight 전용 DB                                        |
| docrunner: python 3.12.16-slim, LibreOffice 7.4.7, Python 패키지(해시 고정) | ADR 037    | MIT/BSD/MPL | Hermes 문서 스크립트 실행 (ADR 033)                      |

## 남은 일 / 다음 단계로 넘긴 것

- T6.45(선택) 원격 MCP OAuth는 하지 않았다. 헤더(Bearer) 방식만 지원한다.
- stdio MCP와 스킬 `scripts/` 실행은 7단계(T7.13, T7.14).
- 한국어 메모리 품질(T6.55): 실제 Hindsight + 목 LLM으로 retain/recall/reflect, 한국어 질의 recall 1위(리랭커 0.995)를 확인했다(ADR 036).
  사실 추출 품질은 LLM에 달려 있어, 사용자 provider를 연결한 뒤 같은 절차(ADR 036 "확인 결과 5")로 다시 확인한다.
- 단가는 기본 구간만 반영한다(200k 초과 구간 미반영, 대시보드에 추정치로 표시). models.dev 온라인 갱신 버튼은 후속.
- PDF 양식 필드 값의 한글은 reportlab 제약으로 표시되지 않는다(ADR 037).
