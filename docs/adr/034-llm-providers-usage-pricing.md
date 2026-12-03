# 034. LLM provider 레지스트리, 사용량 정규화, 단가 출처(models.dev)

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.9, TASK R12, R13, T6.1~T6.9, ADR 031

## 배경

SPEC 7.9는 레포의 모든 LLM 호출을 `packages/llm`이 돌려주는 AI SDK 모델 객체로만 하라고 정한다. 6단계를 시작하려면 다음을 정해야 한다.

- 등록할 provider 패키지, 정확한 버전, 각 팩토리가 받는 설정(R12)
- 사용량(usage) 필드 이름, 미들웨어 API, tool-calling 루프와 승인 API(R12)
- 단가 데이터의 출처와 라이선스, 초기 단가(R13)

제약: `@ai-sdk/*`와 벤더 SDK는 `packages/llm` 밖에서 import하지 않는다(lint). 의존성 버전은 정확히 고정한다. 시크릿(API 키)은 `secrets`에 암호화해 저장하고 로그와 응답에 넣지 않는다.

## 조사 결과

### R12: AI SDK (2026-12-03 확인)

npm registry `latest` dist-tag와 패키지 타입 선언(`dist/*.d.ts`)을 직접 내려받아 확인했다. 문서는 https://ai-sdk.dev 를 참고했다.

- **`ai` 7.0.188** (2026-12-02, Apache-2.0). 현재 메이저는 **v7**이다. v5/v6은 `ai-v5`(5.0.295), `ai-v6`(6.0.342) 태그로 유지보수만 한다.
  - 의존: `@ai-sdk/provider` 4.0.40, `@ai-sdk/provider-utils` 5.0.87, `@ai-sdk/gateway` 4.0.161. peer `zod ^3.25.76 || ^4.1.8`(레포는 zod 4.6.7).
  - 언어 모델 스펙은 **`LanguageModelV4`**(`specificationVersion: 'v4'`). `ai`는 V2/V3 모델도 받는다.
- v6 대비 이름 변경(옛 이름은 `@deprecated` 별칭으로 남음):
  - `system` → **`instructions`**. `messages` 안의 system 메시지는 기본 거부(`allowSystemInMessages: false`).
  - `stepCountIs` → **`isStepCount`**(별칭 유지). `generateText`/`streamText` 기본값은 `isStepCount(1)`.
  - `onStepFinish` → **`onStepEnd`**, `onFinish` → **`onEnd`**, `result.fullStream` → **`result.stream`**, `totalUsage` → **`usage`**(모든 스텝 합계).
  - `generateObject`/`streamObject`는 deprecated. **`generateText({ output: Output.object({ schema }) })`**를 쓴다.
  - 도구별 `needsApproval`은 deprecated. 호출 단위 **`toolApproval`** 설정을 쓴다.
  - `@ai-sdk/google`의 팩토리는 **`createGoogle`**(`createGoogleGenerativeAI` 없음).
  - `tool()`에서 `execute`를 빼면 `outputSchema`가 필수다(타입 수준).
- **usage 타입**
  - `ai`의 `LanguageModelUsage`(결과, 콜백, `finish-step` 파트): `inputTokens`, `inputTokenDetails.{noCacheTokens, cacheReadTokens, cacheWriteTokens}`,
    `outputTokens`, `outputTokenDetails.{textTokens, reasoningTokens}`, `totalTokens`, `raw?`. 모든 숫자는 `number | undefined`.
  - provider 스펙의 `LanguageModelV4Usage`(미들웨어가 보는 값, `@ai-sdk/provider`): `inputTokens.{total, noCache, cacheRead, cacheWrite}`,
    `outputTokens.{total, text, reasoning}`, `raw?`. 스트림에서는 `{ type: 'finish', usage, finishReason: { unified, raw } }` 파트에 실린다.
  - `inputTokens.total`은 캐시 읽기/쓰기를 포함하고, `noCache`가 캐시가 아닌 부분이다. `outputTokens.total`은 추론 토큰을 포함한다.
- **미들웨어**: `wrapLanguageModel({ model, middleware, modelId?, providerId? }) => LanguageModelV4` (`ai`). 미들웨어 타입은
  `LanguageModelV4Middleware`(`@ai-sdk/provider`, `specificationVersion: 'v4'` 필수) 또는 `LanguageModelMiddleware`(`ai`, `specificationVersion` 선택).
  훅: `transformParams`, `wrapGenerate({ doGenerate, doStream, params, model })`, `wrapStream({ ... })`. 미들웨어는 **모델 호출(스텝) 1회마다** 실행된다.
- **도구 승인(내장)**: `generateText`/`streamText({ toolApproval })`. 값은 도구별 맵(`'not-applicable' | 'approved' | 'denied' | 'user-approval'`, `{ type, reason }`, 또는 함수)이나
  전체 함수 `({ toolCall, tools, toolsContext, messages, runtimeContext }) => status`. `'user-approval'`이면 루프가 멈추고(`stoppedBy: 'approval'`)
  결과 `content`/스트림에 `{ type: 'tool-approval-request', approvalId, toolCall, reason?, isAutomatic? }`가 나온다.
  앱은 `responseMessages`를 기록에 붙이고 `{ role: 'tool', content: [{ type: 'tool-approval-response', approvalId, approved, reason? }] }`를 추가해 다시 호출한다.
  승인이면 SDK가 그 도구의 `execute`를 실행하고, 거부면 모델에 `execution-denied` 결과가 간다. 선택 기능 `experimental_toolApprovalSecret`(HMAC 서명)으로 위조 승인을 막을 수 있다.
- **메시지 형태**(`ModelMessage`, `@ai-sdk/provider-utils`를 `ai`가 재노출): tool-call 파트 `{ type: 'tool-call', toolCallId, toolName, input }`,
  tool-result 파트 `{ type: 'tool-result', toolCallId, toolName, output }`, `output`은 `{ type: 'text' | 'json' | 'error-text' | 'error-json', value }`,
  `{ type: 'execution-denied', reason? }`, `{ type: 'content', value: [...] }` 중 하나.
- **테스트**: `ai/test`의 `MockLanguageModelV4({ provider?, modelId?, doGenerate?, doStream? })`. `doGenerate`는 함수 또는 결과 객체(배열이면 차례로),
  결과는 `{ content, finishReason: { unified, raw }, usage: LanguageModelV4Usage, warnings }`. `convertArrayToReadableStream`, `simulateReadableStream`, `mockValues`도 있다.
- **provider 패키지** (모두 2026-12-01~02 릴리스, Apache-2.0, `@ai-sdk/provider` 4.0.40 기준, V4 스펙)

| providerId        | 패키지                      | 버전    | 팩토리                   | 주요 설정                                                                                                   |
| ----------------- | --------------------------- | ------- | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| openai            | `@ai-sdk/openai`            | 4.0.128 | `createOpenAI`           | `apiKey`, `baseURL`, `organization`, `project`, `headers`                                                   |
| anthropic         | `@ai-sdk/anthropic`         | 4.0.113 | `createAnthropic`        | `apiKey` 또는 `authToken`, `baseURL`, `headers`                                                             |
| google            | `@ai-sdk/google`            | 4.0.130 | `createGoogle`           | `apiKey`, `baseURL`, `headers`                                                                              |
| google-vertex     | `@ai-sdk/google-vertex`     | 5.0.152 | `createGoogleVertex`     | `project`, `location`, `apiKey`(express) 또는 `googleAuthOptions.credentials`(서비스 계정), `baseURL`       |
| amazon-bedrock    | `@ai-sdk/amazon-bedrock`    | 5.0.153 | `createAmazonBedrock`    | `region`, `apiKey`(Bedrock API 키) 또는 `accessKeyId`/`secretAccessKey`/`sessionToken`, `baseURL`           |
| azure             | `@ai-sdk/azure`             | 4.0.136 | `createAzure`            | `resourceName` 또는 `baseURL`, `apiKey`, `apiVersion`, `useDeploymentBasedUrls`                             |
| mistral           | `@ai-sdk/mistral`           | 4.0.93  | `createMistral`          | `apiKey`, `baseURL`, `headers`                                                                              |
| groq              | `@ai-sdk/groq`              | 4.0.90  | `createGroq`             | 〃                                                                                                          |
| xai               | `@ai-sdk/xai`               | 5.0.55  | `createXai`              | 〃                                                                                                          |
| deepseek          | `@ai-sdk/deepseek`          | 3.0.93  | `createDeepSeek`         | 〃                                                                                                          |
| cohere            | `@ai-sdk/cohere`            | 4.0.90  | `createCohere`           | 〃                                                                                                          |
| togetherai        | `@ai-sdk/togetherai`        | 3.0.101 | `createTogetherAI`       | 〃                                                                                                          |
| fireworks         | `@ai-sdk/fireworks`         | 3.0.102 | `createFireworks`        | 〃                                                                                                          |
| cerebras          | `@ai-sdk/cerebras`          | 3.0.99  | `createCerebras`         | 〃                                                                                                          |
| perplexity        | `@ai-sdk/perplexity`        | 5.0.41  | `createPerplexity`       | 〃                                                                                                          |
| deepinfra         | `@ai-sdk/deepinfra`         | 3.0.100 | `createDeepInfra`        | 〃                                                                                                          |
| moonshotai        | `@ai-sdk/moonshotai`        | 3.0.99  | `createMoonshotAI`       | 〃                                                                                                          |
| alibaba           | `@ai-sdk/alibaba`           | 2.0.97  | `createAlibaba`          | 〃                                                                                                          |
| huggingface       | `@ai-sdk/huggingface`       | 2.0.100 | `createHuggingFace`      | 〃                                                                                                          |
| baseten           | `@ai-sdk/baseten`           | 2.1.79  | `createBaseten`          | `apiKey`, `baseURL`, `modelURL`(전용 배포)                                                                  |
| minimax           | `@ai-sdk/minimax`           | 3.0.90  | `createMiniMax`          | `apiKey`, `baseURL`, `headers`                                                                              |
| openai-compatible | `@ai-sdk/openai-compatible` | 3.0.98  | `createOpenAICompatible` | **`name`, `baseURL` 필수**, `apiKey`, `headers`, `queryParams`, `includeUsage`, `supportsStructuredOutputs` |

- 제외한 공식 패키지: `@ai-sdk/vercel` 3.0.30(2026-08-11 이후 릴리스 없음, provider 4.0.7), `@ai-sdk/gateway`(Vercel 호스팅 게이트웨이. `ai`의 의존성이지만 직접 쓰지 않는다).
  이미지/음성 전용(`@ai-sdk/fal`, `luma`, `replicate`, `elevenlabs` 등)은 6단계 범위 밖.
- 공식 provider는 `apiKey`/`baseURL`이 없으면 **환경변수로 대체**한다(`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY`, `AWS_*` 등).
  `ai`에 문자열 모델 ID(`"anthropic/claude-..."`)를 넘기면 `@ai-sdk/gateway`로 간다.
- **커뮤니티 provider**

| 패키지                        | 버전  | 게시일     | 라이선스   | 스펙                                         | 비고                                                                         |
| ----------------------------- | ----- | ---------- | ---------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| `@openrouter/ai-sdk-provider` | 3.1.0 | 2026-09-19 | Apache-2.0 | V4, peer `ai ^7`                             | OpenRouter 공식. `createOpenRouter({ apiKey, baseURL, headers, extraBody })` |
| `ollama-ai-provider-v2`       | 4.1.0 | 2026-10-22 | Apache-2.0 | V4, peer `ai ^7`, `@ai-sdk/provider ^4.0.21` | `createOllama({ baseURL, headers })`. 의존성이 `@ai-sdk/*`뿐                 |
| `ai-sdk-ollama`               | 4.6.5 | 2026-12-01 | MIT        | V4, peer `ai ^7.0.137`                       | `ollama` 클라이언트, `jsonrepair` 의존. 대안으로 기록                        |
| `zhipu-ai-provider`           | 0.4.1 | 2026-11-22 | Apache-2.0 | **V3** (`@ai-sdk/provider ^3`)               | 제외. Z.AI는 openai-compatible로 등록 가능                                   |
| `@requesty/ai-sdk`            | 3.6.7 | 2026-11-10 | Apache-2.0 | **V3**                                       | 제외                                                                         |
| `ollama-ai-provider`          | 1.2.0 | 2025-01-17 | Apache-2.0 | V1                                           | 방치됨. 제외                                                                 |
| `@portkey-ai/vercel-provider` | 2.1.0 | 2025-02-28 | Apache-2.0 | V1                                           | 방치됨. 제외                                                                 |

- **모델 목록 API** (HTTP로 직접 조회, 응답은 zod로 검증)
  - OpenAI `GET https://api.openai.com/v1/models` (`Authorization: Bearer`), Mistral `GET https://api.mistral.ai/v1/models`, Groq `GET https://api.groq.com/openai/v1/models`,
    xAI `GET https://api.x.ai/v1/models`, DeepSeek `GET https://api.deepseek.com/models`, Together `GET https://api.together.xyz/v1/models`,
    Fireworks `GET https://api.fireworks.ai/inference/v1/models`, Cerebras `GET https://api.cerebras.ai/v1/models`, Moonshot `GET https://api.moonshot.ai/v1/models`,
    DeepInfra `GET https://api.deepinfra.com/v1/openai/models`. 모두 Bearer, 응답 `{ data: [{ id }] }`.
  - Anthropic `GET https://api.anthropic.com/v1/models` (`x-api-key`, `anthropic-version: 2023-06-01`), 응답 `{ data: [{ id, display_name }], has_more, last_id }`.
  - Google `GET https://generativelanguage.googleapis.com/v1beta/models` (`x-goog-api-key`), 응답 `{ models: [{ name: 'models/...', supportedGenerationMethods }], nextPageToken }`.
  - Cohere `GET https://api.cohere.com/v1/models` (Bearer), OpenRouter `GET https://openrouter.ai/api/v1/models`(인증 불필요, 가격 포함).
  - Ollama `GET {baseURL}/api/tags` → `{ models: [{ name, model }] }`. OpenAI 호환 `GET {baseURL}/models`.
  - 목록 API가 없거나 별도 인증이 필요한 곳(Perplexity, Azure 배포, Bedrock(SigV4 `ListFoundationModels`), Vertex, Baseten, MiniMax, Alibaba, Hugging Face)은 수동 입력.

### R13: 단가 데이터 출처 (2026-12-03 확인)

| 출처                                                         | 라이선스                                                      | 형태                                                                                                                          | 평가                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **models.dev** (`anomalyco/models.dev`, 구 `sst/models.dev`) | **MIT** (LICENSE 확인)                                        | `https://models.dev/api.json` (약 6.7MB, provider 326개). `provider.models[id].cost.{input, output, cache_read, cache_write}` | 100만 토큰당 USD. provider ID와 `npm` 필드가 AI SDK 패키지와 맞는다. 2026-12-03 갱신 |
| LiteLLM `model_prices_and_context_window.json`               | MIT (`enterprise/` 제외). GitHub에는 `NOASSERTION`으로 표시됨 | 키 7,259개, 토큰당 단가(`input_cost_per_token` 등), `litellm_provider`                                                        | 범위는 가장 넓다. 키 체계가 LiteLLM 고유라 매핑이 필요하다                           |
| OpenRouter `/api/v1/models`                                  | 이용약관 적용, 데이터 재배포 라이선스 명시 없음               | 토큰당 문자열 단가                                                                                                            | OpenRouter 경유 가격이라 직접 호출 가격과 다를 수 있다. 번들 부적합                  |

- models.dev 비용 객체에는 `context_over_200k`(200k 토큰 초과 구간 단가), `tiers`, `reasoning`, `input_audio` 같은 추가 키가 있는 모델이 있다.
  예: `gpt-5.4`는 기본 2.5/15, 200k 초과 5/22.5. `gemini-3.1-pro-preview`, `grok-4.x`도 구간 단가가 있다.

## 결정

1. **AI SDK v7로 고정**: `ai` 7.0.188과 위 표의 provider 버전을 정확히 고정한다. `@ai-sdk/provider` 4.0.40, `@ai-sdk/provider-utils` 5.0.87도 직접 의존성으로 고정한다(타입 import용).
   provider 패키지는 같은 PR에서 함께 올린다(서로 정확한 버전으로 의존). `ai`는 `@ai-sdk/mcp` 2.0.109(ADR 031)와 같은 릴리스 라인이다.
2. **레지스트리** (`packages/llm/src/registry.ts`, T6.1): `providerId → ProviderEntry`.
   - `ProviderEntry = { id, label, package, factory, kind: 'official' | 'community' | 'compatible', settings: z.ZodObject, secretKeys: string[], listModels: ListModelsMethod, docs }`.
   - `factory(settings, secrets) => ProviderV4`처럼 쓰는 함수. 정적 import로 등록하고 동적 `import()`는 쓰지 않는다(번들/타입 확인).
   - `settings`: 평문 설정(`baseURL`, `region`, `project`, `location`, `resourceName`, `apiVersion`, `headers` 키 이름 등). `secretKeys`: 시크릿 저장소에 둘 값(`apiKey`, `secretAccessKey`, 서비스 계정 JSON, 커스텀 헤더 값).
   - `ListModelsMethod = { type: 'openai' | 'anthropic' | 'google' | 'ollama' | 'cohere' | 'openrouter', path } | { type: 'manual' }`.
   - 6단계 등록: 위 표의 공식 21개 + `openai-compatible` + 커뮤니티 `openrouter`(`@openrouter/ai-sdk-provider`), `ollama`(`ollama-ai-provider-v2`).
     새 provider는 의존성 + 레지스트리 항목 하나로 끝난다. V3 이하 스펙 패키지는 등록하지 않는다(필요하면 openai-compatible).
   - **환경변수 대체 차단**: 팩토리를 부를 때 `apiKey`와 `baseURL`을 항상 명시한다. 시크릿이 비어 있으면 팩토리를 부르지 않고 `AppError`(키 이름만)로 실패한다.
     문자열 모델 ID는 쓰지 않는다(`getModel`은 항상 모델 객체를 돌려준다). baseURL은 zod로 검증하고(https, 사설망/localhost는 http 허용), compose 내부 호스트명은 거부한다(ADR 031과 같은 규칙).
   - OpenAI는 기본 `provider(modelId)`(Responses API), openai-compatible은 `provider.chatModel(modelId)`를 쓴다.
3. **`getModel(purpose)`** (T6.4): DB의 용도별 기본 모델 → 레지스트리로 provider 생성 → `wrapLanguageModel({ model, middleware: [budgetGuard, usageRecorder] })`.
   미들웨어는 `LanguageModelV4Middleware`로 쓴다. 호출 메타데이터(용도, run ID)는 `getModel(purpose, { runId })` 클로저로 미들웨어에 넘긴다.
4. **사용량 정규화** (T6.6): 미들웨어가 V4 usage를 받아 아래로 바꿔 `llm_usage`에 넣는다. 스텝(모델 호출)마다 1행.
   - `input_tokens = inputTokens.total`, `cache_read_tokens = inputTokens.cacheRead`, `cache_write_tokens = inputTokens.cacheWrite`,
     `uncached_input_tokens = inputTokens.noCache ?? max(0, total - cacheRead - cacheWrite)`, `output_tokens = outputTokens.total`, `reasoning_tokens = outputTokens.reasoning`.
   - provider가 주지 않은 값은 `null`(0으로 만들지 않는다). `raw`는 저장하지 않는다(크기, 민감도).
   - `wrapGenerate`: 성공 시 기록, 예외 시 `status = 'error'`(토큰 null)로 기록하고 다시 던진다.
   - `wrapStream`: `TransformStream`으로 `finish` 파트의 usage를 잡는다. `flush`에서 기록하고, `cancel`(사용자 중지, abort, 하류 오류)에서도 기록한다.
     `finish` 파트 없이 끝나면 `status = 'aborted'`, 토큰 null. 한 호출에 한 번만 기록한다.
   - 상태 값: `ok | error | aborted`. finish reason은 `finishReason.unified`를 저장한다.
5. **비용 계산** (T6.6, T6.7): 100만 토큰당 단가로
   `cost = uncached × input + cacheRead × (cacheRead단가 ?? input) + cacheWrite × (cacheWrite단가 ?? input) + output × output단가`.
   - 모델 단가가 없으면 `cost = null`("단가 미설정"). 0으로 가정하지 않는다. 출력 토큰이 null이면 cost도 null.
   - 캐시 단가가 비어 있으면 입력 단가로 계산한다(과소 계산 방지). 추론 토큰은 출력 토큰에 포함되어 있으므로 따로 더하지 않는다.
   - 계산 시점 단가를 `llm_usage.price_snapshot`(JSON)에 같이 저장한다. 금액은 `numeric`(소수 6자리 이상)으로 저장한다.
   - 200k 초과 구간 단가와 배치 할인은 1차에서 반영하지 않는다(기본 구간만). 대시보드에 "추정치"로 표시한다.
6. **단가 출처와 스냅샷** (T6.8): **models.dev**(MIT)를 채택한다.
   - `packages/llm/src/prices.snapshot.json`: 2026-12-03 `api.json`에서 openai 14, anthropic 11, google 8, mistral 5, xai 4, deepseek 3, groq 3, 총 48개 모델의
     `{ providerId, modelId, input, output, cacheRead, cacheWrite, currency: 'USD', source }`. 값은 가공 없이 옮겼다.
   - 기동 시 `model_prices`에 없는 행만 넣는다(`source = 'snapshot'`). 사용자가 고친 행(`source = 'user'`)은 덮어쓰지 않는다.
   - 저작권 표시: `packages/llm/THIRD_PARTY.md`(새 파일)에 models.dev MIT 고지를 둔다.
   - 자동 갱신(온라인 `api.json` 조회)은 1차에서 하지 않는다. 설정 UI에 "models.dev에서 단가 가져오기" 버튼(수동, 미리보기 후 적용)을 후속 작업으로 둔다.
7. **예산** (T6.9): 월 합계는 `cost`가 있는 행만 더하고, `cost = null` 호출 수를 따로 보여 준다. 차단 옵션은 `budgetGuard` 미들웨어가
   `wrapGenerate`/`wrapStream` 진입 시 확인해 `AppError`(`BUDGET_EXCEEDED`)를 던진다. 80%/100% 알림은 기록 후 한 달에 한 번씩만 보낸다.
8. **에이전트 루프 API** (T6.16~T6.21에서 사용): `streamText({ model, instructions, messages, tools, toolApproval, stopWhen: isStepCount(n), abortSignal, onStepEnd })`.
   승인 대기는 내장 `toolApproval: 'user-approval'`을 쓴다. 루프가 끝나면(`stoppedBy === 'approval'`) `responseMessages`와 승인 요청을 `agent_runs`/`agent_approvals`에 저장하고,
   사용자가 응답하면 `tool-approval-response`를 붙여 같은 도구 집합으로 다시 호출한다. 승인 서명(`experimental_toolApprovalSecret`)은 실험 기능이라 쓰지 않고,
   서버가 저장한 `approvalId`와 대조한다.
9. **lint**: `ollama-ai-provider-v2`는 현재 패턴(`*-ai-provider`)에 걸리지 않는다. `*-ai-provider-*`, `ai-sdk-*`를 금지 패턴에 추가한다.

## 결과

- 장점: provider 추가가 의존성 + 레지스트리 항목 하나로 끝난다. 사용량은 SDK 스펙 한 곳(V4 usage)에서 정규화되어 모든 호출(에이전트, 스포트라이트, 메모리 프록시)에 같은 규칙이 적용된다.
  단가 데이터는 MIT라 스냅샷을 레포에 넣을 수 있다.
- 단점: 공식 provider 21개 + 커뮤니티 2개로 의존성이 많다(Vertex는 `google-auth-library`, Bedrock은 `aws4fetch`/`@smithy/*`를 가져온다). 구간 단가를 반영하지 않아 긴 컨텍스트 호출은 비용이 적게 잡힐 수 있다.
  models.dev는 커뮤니티 데이터라 틀릴 수 있다(사용자가 수정 가능).
- 따라오는 작업: T6.1~T6.9 구현, `packages/llm/THIRD_PARTY.md` 고지, `.oxlintrc.json` 패턴 보강.
- 다시 검토할 조건: AI SDK 메이저 변경(v8), V5 스펙 등장, models.dev 라이선스 변경, 구간 단가가 실제 비용에 큰 차이를 낼 때.
