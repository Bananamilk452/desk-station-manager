# 036. Hindsight 연동 확정: 이미지, 인증, LLM 프록시 범위, REST 계약

- 상태: 채택
- 날짜: 2026-12-03
- 관련: ADR 032(이 ADR이 032의 `[확인 필요]` 1~4를 확정하고 해당 부분을 대체한다), SPEC 7.10.5, TASK R19, T6.46~T6.55

> **결론: ADR 032의 계획을 막는 문제는 없다.** `HINDSIGHT_API_LLM_PROVIDER=openai`는 사용자 지정 base URL의 **`POST {base}/chat/completions`만** 쓴다.
> Responses API, `tools`/`tool_choice`, 스트리밍을 쓰지 않는다. API 키 인증은 OSS 내장 확장으로 켤 수 있다.
> 대신 032와 다른 점이 셋 있다. (1) 권장 임베딩 모델 `hs-embed-1`은 이미지에 **들어 있지 않아** 처음 한 번은 인터넷으로 받아야 한다(아래 결정 2의 일회성 서비스).
> (2) API 컨테이너 상주 메모리가 **약 1.8~2.5GB**다. (3) **기억 하나를 지우는 DELETE 엔드포인트가 없다**(무효화 또는 문서 단위 삭제).

## 배경

ADR 032는 Hindsight를 기본 compose 서비스로 넣기로 했지만 다섯 가지를 확인하지 못한 채 남겼다: API 인증, 내부 LLM 프록시가 받아야 할 OpenAI API 범위,
이미지와 RAM과 오프라인 모델, pgvector 이미지와 마이그레이션과 백업, 한국어 품질. 이 ADR은 v1.3.1 소스, 공식 문서, 레지스트리, 실제 컨테이너 실행으로 1~4를 확정한다.
5(한국어 품질)는 실제 LLM이 필요해서 T6.55에서 ADR 026 방식으로 따로 기록한다. 여기서는 문서와 구조상 확인한 내용만 적는다.

## 조사 결과 (2026-12-03, Hindsight v1.3.1)

출처는 github.com/hindsightai/hindsight 태그 `v1.3.1`(2026-12-02 릴리스)의 소스, `hindsight-docs/`, 실행 중인 서버의 `/openapi.json`이다.
아래 경로는 레포 기준이다. 실측은 Docker Desktop(WSL2, x86_64)에서 `hindsight-api:1.3.1` + `pgvector/pgvector:pg18` + 목(mock) LLM 서버로 했다.

### 1. API 인증

- 기본값은 **인증 없음**(`DefaultTenantExtension`, `hindsight_api/extensions/builtin/tenant.py`).
- 내장 `ApiKeyTenantExtension`으로 고정 키 인증을 켤 수 있다:
  `HINDSIGHT_API_TENANT_EXTENSION=hindsight_api.extensions.builtin.tenant:ApiKeyTenantExtension`, `HINDSIGHT_API_TENANT_API_KEY=<키>`.
  헤더는 `Authorization: Bearer <키>`(접두사 없이 키만 보내도 된다. `api/http.py` `get_request_context`).
- 실측: `/v1/...`와 `/mcp/...`는 키가 없거나 틀리면 **401** `{"detail":"Authentication failed: Invalid API key"}`.
  `/health`, `/health/ready`, `/health/live`, `/version`, `/metrics`, `/openapi.json`, `/docs`는 **인증 없이** 열린다.
- 키 비교는 파이썬 `!=`이라 상수 시간이 아니다. 격리된 네트워크에서만 쓰므로 받아들인다.
- MCP는 기본으로 켜져 있다(`HINDSIGHT_API_MCP_ENABLED=true`). 쓰지 않으니 끈다.

### 2. LLM 클라이언트 (provider=openai, 사용자 지정 base URL)

- 분기: `engine/llm_wrapper.py` 961~1006행. `openai`는 `providers.OpenAICompatibleLLM`을 쓴다(`engine/providers/openai_compatible_llm.py`).
  `openai-responses`라는 별도 provider만 `/v1/responses`를 쓴다. 우리는 쓰지 않는다.
- 엔드포인트: OpenAI Python SDK `AsyncOpenAI(base_url=...)`의 `chat.completions.create`를 쓴다. 따라서 `POST {base_url}/chat/completions`이고 **non-streaming**이다.
  base URL에 경로가 있으면 그대로 쓴다(`_ensure_v1_base_url`은 경로 없는 주소에만 `/v1`을 붙인다).
  배치 API(`/files`, `/batches`)는 `retain_batch_enabled`를 켰을 때만 쓴다(기본 꺼짐). `/models`는 `HINDSIGHT_WAIT_FOR_DEPS=true`일 때만 호출한다(기본 꺼짐).
- **tools/function calling은 보내지 않는다.** reflect의 도구 루프도 함수 목록을 시스템 프롬프트에 적고, 각 턴의 호출을 `response_format` JSON 스키마로 받는다
  (`engine/providers/tools_via_schema.py` 머리말: "No provider is ever sent `tools` or `tool_choice`"). 이전 호출과 결과는 평범한 assistant/user 턴으로 다시 보낸다.
- 요청 본문(`call()` 1316~1427행, 실측으로 확인):
  - 항상 `model`, `messages`. 메시지는 `role`이 `system`/`user`/`assistant`이고 `content`는 문자열이다.
    `HINDSIGHT_API_LLM_VISION`이 켜져 있으면 이미지 파트 배열이 올 수 있다(openai provider는 기본이 켜짐). 그래서 `false`로 고정한다.
  - 토큰 상한은 **`max_tokens`**다. 사용자 지정 base URL이면 `max_tokens`를 쓴다(`_max_tokens_param_name`).
    단 모델 이름에 `gpt-5`, `gpt-6`, `o1`, `o3`가 들어 있으면 `max_completion_tokens`를 쓰고, temperature를 빼고, 상한을 최소 16000으로 올린다. 그래서 모델 이름을 `desk-memory`로 정한다.
  - `temperature`: retain 0.1, consolidation 0.0, reflect 0.9. 시작 시 연결 확인 호출에는 temperature가 없다.
  - `response_format`(구조화 출력이 필요한 호출만):
    - retain(사실 추출), consolidation, mental model: **`{"type":"json_object"}`**. JSON 스키마는 시스템 프롬프트 끝에 텍스트로 붙고, user 메시지 앞에 "Return valid json only."가 붙는다.
    - reflect 도구 턴: **`{"type":"json_schema","json_schema":{"name":"response","strict":true,"schema":{...}}}`**
      (`HINDSIGHT_API_LLM_STRICT_SCHEMA_REFLECT` 기본 true, `reflect/agent.py` 937·1459행). 스키마는 OpenAI strict 형태다:
      모든 필드가 required이고, `additionalProperties:false`이며, 선택 값은 `anyOf [..., {"type":"null"}]`로 쓴다.
    - `HINDSIGHT_API_LLM_OPENAI_COMPATIBLE_ENFORCE_SCHEMA=true`일 때만 `strict:false` json_schema가 온다(기본 꺼짐).
  - 보내지 않는 것(우리 설정 기준): `stream`, `tools`, `tool_choice`, `parallel_tool_calls`, `seed`(groq만), `reasoning_effort`(`HINDSIGHT_API_LLM_REASONING_EFFORT`를 정할 때만),
    `service_tier`, `prompt_cache_key`(cache affinity `auto`는 openai.com 호스트에서만 붙는다), `user`(`HINDSIGHT_API_LLM_SEND_BANK_AS_USER` 기본 false), `extra_body`.
  - 헤더: `Authorization: Bearer <HINDSIGHT_API_LLM_API_KEY>`, `User-Agent: hindsight/openai-compatible/1.3.1`, `x-stainless-*`.
- 응답 처리: `choices[0].message.content`를 읽는다. `<think>` 태그와 코드 펜스를 벗겨 내고 JSON을 파싱하거나 검증한다.
  실패하면 오류를 설명하는 user 턴을 덧붙여 다시 묻는다(실측 5번 요청). `finish_reason:"length"`는 출력 초과로 처리하고 retain은 청크를 나눈다.
  `usage.prompt_tokens`/`completion_tokens`를 집계한다. 응답에 `tool_calls`가 와도 읽어 주기는 한다(`native_call_reply`).
- 재시도와 동시성: `HINDSIGHT_API_LLM_MAX_RETRIES` 기본 3(지수 백오프), `HINDSIGHT_API_LLM_TIMEOUT` 기본 120초, `HINDSIGHT_API_LLM_MAX_CONCURRENT` 기본 32.
  429에 `Retry-After`(또는 `x-ratelimit-reset-*`)가 백오프 상한(60초)보다 길면 `ProviderRateLimitResetError`를 내고 작업을 그 시각까지 미룬다(`_raise_provider_quota_defer`).
- 시작할 때 연결 확인 호출(`{"role":"user","content":"Say 'ok'"}`, `max_tokens:512`)을 한 번 한다. 실패해도 경고만 남기고 서버는 뜬다
  (`memory_engine.py` 6665행). 끄려면 `HINDSIGHT_API_SKIP_LLM_VERIFICATION=true`.
- retain 프롬프트에는 `context`와 **`metadata`의 키와 값이 그대로 들어간다**(실측). retain의 `max_tokens` 기본값은 `HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS=64000`이다.
- 임베딩과 리랭커는 LLM 없이 로컬에서 돈다. `HINDSIGHT_API_EMBEDDINGS_PROVIDER=local` + `HINDSIGHT_API_EMBEDDINGS_LOCAL_MODEL=hindsight-ai/hs-embed-1`,
  `HINDSIGHT_API_RERANKER_PROVIDER=local` + `HINDSIGHT_API_RERANKER_LOCAL_MODEL=hindsight-ai/hs-rerank-1`(리랭커 기본값).
  둘 다 `trust_remote_code` 없이 로드된다(실측). 임베딩 기본값은 영어 모델 `BAAI/bge-small-en-v1.5`라서 반드시 바꿔야 한다.

### 3. Docker 이미지

- 이미지는 `ghcr.io/vectorize-io/hindsight-api`(`images.hindsight.ai/hindsight-api`와 같은 이미지. `.github/workflows/release.yml`)이고 태그는 `1.3.1`, `1.3`, `1`, `latest`다.
  - 1.3.1 index digest: `sha256:d304a0c10618a4a8a2da4e2da2360faef5fc306a11ed640c2f02651363a2b47b`. 압축 크기 amd64 1.84GiB, arm64 1.78GiB. 풀었을 때 디스크 6.5GB.
  - `hindsight`(standalone)는 API에 웹 UI(:9999)를 더한 이미지다. `hindsight-api`는 **UI가 없는 API 전용**이고 포트는 8888뿐이다. `-slim` 변형은 로컬 모델 런타임이 없어 우리에게 맞지 않는다.
- 모델: 빌드할 때 `BAAI/bge-small-en-v1.5`, `hindsight-ai/hs-rerank-1`, `google/embeddinggemma-2`(knowledge bank용)를 미리 받아 둔다
  (`docker/standalone/Dockerfile` 220~257행). **`hs-embed-1`은 없어서 첫 기동 때 Hugging Face에서 받는다**(실측 "Fetching 10 files").
  캐시는 `HF_HOME`을 따로 정하지 않은 `/home/hindsight/.cache/huggingface`이고 실측 크기는 2.1GB였다. 컨테이너는 UID 1000(`hindsight`)으로 돈다.
- RAM: 실측 RSS는 기동 직후 2.2~2.5GB, 재기동 후 유휴 1.8GB였다. 처음 기동은 모델을 받는 데 약 45초가 걸렸다(서버 시작까지 포함).
  startup 대기 기본값은 300초(`HINDSIGHT_API_MODEL_INIT_TIMEOUT`).
- 포트는 API `8888`(`HINDSIGHT_API_PORT`)이다. 헬스는 `/health/ready`(=`/health`, DB 연결 확인, 실패 시 503)와 `/health/live`.
  이미지에 curl과 wget이 없어서 `python3 -m hindsight_api.http_probe <url> <timeout>`을 쓴다(`start-all.sh`가 쓰는 방식).
- 종료할 때 진행 중인 작업을 최대 60초 동안 정리한다. `stop_grace_period: 75s`를 권장한다(`start-all.sh` 주석).

### 4. 데이터베이스

- `HINDSIGHT_API_DATABASE_URL=postgresql://user:pw@host:5432/db`. 설정하지 않으면 내장 pg0를 쓴다.
- **기동할 때 마이그레이션을 자동으로 실행한다**(alembic, `HINDSIGHT_API_RUN_MIGRATIONS_ON_STARTUP` 기본 true).
  필요한 확장도 직접 만든다. 실측으로 `vector 0.8.7`, `pg_trgm`, `btree_gin`이 생겼다. 그래서 DB 사용자는 확장을 만들 권한(공식 이미지의 `POSTGRES_USER`는 슈퍼유저)이 필요하다.
- 공식 compose 예시는 `pgvector/pgvector:pg18`을 쓴다(`docker/docker-compose/external-pg`). 고정 태그는 `pgvector/pgvector:0.8.7-pg18`이다
  (index digest `sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782`, 압축 약 158MB).
- 키워드(BM25) 검색 기본값은 PostgreSQL `english` 사전(`native`)이다. 한국어 형태소를 나누지 못한다.
  CJK용으로 `pgroonga`(별도 이미지 `groonga/pgroonga`+pgvector, PG17)와 `pg_search`(`korean_lindera`)가 있다(`docs/developer/multilingual.mdx`).
- 백업은 일반 `pg_dump`로 한다. 특별한 절차는 문서에 없다. 덤프에는 `CREATE EXTENSION`이 들어 있어서 같은 pgvector 이미지에 복원하면 된다(복원 자체는 이번에 실측하지 않았다).
- LLM 요청 추적(`HINDSIGHT_API_LLM_TRACE_ENABLED`)은 기본으로 켜져 있다. 프롬프트와 응답을 `llm_requests` 테이블에 저장하고(실측 29행), 문서를 지워도 하루 동안 남는다(`LLM_TRACE_DELETE_WITH_DOCUMENT` 기본 false).

### 5. REST API (v1.3.1 `/openapi.json`, 실측 응답 포함)

모든 경로의 접두사는 `/v1/default`이고 bank 경로는 `/v1/default/banks/{bank_id}`다. 오류는 FastAPI 형식 `{"detail": "..."}`이고, 422는 `{"detail":[{loc,msg,type,...}]}`다.

| 용도                | 메서드와 경로                                                      | 비고                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| bank 생성/갱신      | `PUT /banks/{id}`                                                  | 본문 필드는 모두 선택이다(`retain_mission`, `reflect_mission`, `enable_observations`, `observations_mission`, `retain_extraction_mode` 등). 응답은 `BankProfileResponse` |
| bank 설정 조회/변경 | `GET`/`PATCH /banks/{id}/config`                                   | `PATCH` 본문은 `{"updates":{...}}`이고 응답은 `{bank_id, config, overrides}`. 없는 bank는 404                                                                            |
| Memory Defense      | `PATCH /banks/{id}/config`                                         | `{"updates":{"memory_defense":{"enabled":true,"rules":[{"on":"sensitive_data","action":"redact"}]}}}`. 잘못된 action은 422. 선택 필드 `exclude:[label]`                  |
| bank 삭제           | `DELETE /banks/{id}`                                               | 문서, 기억, 엔티티, 프로필을 모두 지운다                                                                                                                                 |
| bank 목록           | `GET /banks?limit&offset&q`                                        | `{banks:[...], total, limit, offset}`                                                                                                                                    |
| retain              | `POST /banks/{id}/memories`                                        | 아래 예시. `async` 기본값 false(동기)                                                                                                                                    |
| recall              | `POST /banks/{id}/memories/recall`                                 | 아래 예시                                                                                                                                                                |
| reflect             | `POST /banks/{id}/reflect`                                         | 아래 예시                                                                                                                                                                |
| 기억 목록           | `GET /banks/{id}/memories/list`                                    | `type, q, state, document_id, entity_id, tags[], tags_match, time_field, start_date, end_date, limit(기본 100, 최대 1000), offset`, 최신순                               |
| 기억 하나           | `GET /banks/{id}/memories/{memory_id}`                             | 없으면 404                                                                                                                                                               |
| 기억 무효화         | `PATCH /banks/{id}/memories/{memory_id}`                           | `{"state":"invalidated","reason":"..."}`. 되돌릴 수 있고(`"valid"`) recall과 consolidation에서 빠진다. 관찰(observation)은 대상이 아니다                                 |
| 기억 하나 삭제      | **없음**                                                           | `DELETE .../memories/{id}`는 405(실측)                                                                                                                                   |
| 문서 목록/조회      | `GET /banks/{id}/documents`, `GET /banks/{id}/documents/{doc_id}`  | 목록은 `{items, total, limit, offset, total_is_estimate}`. 조회는 원문(`original_text`, 가려진 상태)을 포함한다                                                          |
| 문서 삭제           | `DELETE /banks/{id}/documents/{doc_id}`                            | 문서, 문서에서 나온 기억, 링크를 지우고 낡은 observation도 정리한다(`memory_engine.py` 11930행~)                                                                         |
| 전체 기억 삭제      | `DELETE /banks/{id}/memories?type=`                                | 기억 단위만 지운다. bank 프로필과 설정은 남는다                                                                                                                          |
| 작업 상태           | `GET /banks/{id}/operations/{op_id}`, `GET /banks/{id}/operations` | status는 `pending                                                                                                                                                        | processing | completed | failed | cancelled | not_found` |
| 헬스/버전           | `GET /health/ready`, `GET /health/live`, `GET /version`            | 인증이 필요 없다. `/version`은 `{"api_version":"1.3.1","features":{...}}`                                                                                                |

- **recall은 메타데이터로 거르지 못한다.** 필터는 `tags`/`tags_match`(`any`(기본, 태그 없는 기억 포함)|`all`|`any_strict`|`all_strict`|`exact`)와
  `tag_groups`(`{and|or|not}` 조합), `types`, `temporal_window`, `min_scores`뿐이다. 결과의 `metadata`는 `Record<string,string>`으로 돌아온다.
- retain `metadata`의 값은 **문자열만** 받는다(`{"tainted":false}`는 422, 실측). 목록과 조회 응답의 `metadata`는 `Record<string, unknown>`이다.
- Memory Defense(`extensions/memory_defense.py`): OSS는 `sensitive_data` 탐지기 하나에 정규식 45개를 쓴다. 기본은 꺼져 있다.
  **LLM 추출 전에** `content`만 검사한다(`retain/orchestrator.py` 1846행~). 실측으로 `sk-ant-...`가 `[REDACTED:anthropic_key]`로 저장됐다.
  `context`, `metadata`, `tags`는 검사하지 않는다. 한국 주민등록번호와 전화번호 패턴은 없다(신용카드와 미국 SSN만 있다).

### 다국어 (한국어) — 문서 기준, 품질 실측은 T6.55

- "multilingual support depends entirely on your LLM's language capabilities"(`multilingual.mdx`). retain 프롬프트는 "Write each fact in the language the Content above is written in."이라고 지시한다(실측).
- `hs-rerank-1`은 en, es, fr, de, pt, ja, ko, zh 8개 언어를 지원한다. `hs-embed-1`도 8개 언어에 384차원이다.
- BM25 기본 `native`(english 사전)는 CJK를 지원하지 않는다. 한국어는 의미(벡터) 검색과 리랭커에 기대게 된다.
  실측에서 한국어 질의 하나는 semantic 0.67, reranker 0.99, keyword 0.30으로 정답이 1위였다(표본 1건).
- 이슈 트래커: 한국어 사용자가 KURE 리랭커를 쓰려고 ONNX 리랭커를 요청했고 반영됐다(#5567→#5748). 한국어 retain/recall 자체의 버그 보고는 찾지 못했다.

## 결정

### 1. 이미지와 버전

- `hindsight`: `ghcr.io/vectorize-io/hindsight-api:1.3.1`(API 전용이라 UI가 없다). 업그레이드는 PR에서 태그를 바꾸고, 바꾸기 전에 `hindsight-pg`를 백업한다(마이그레이션은 앞으로만 간다).
- `hindsight-postgres`: `pgvector/pgvector:0.8.7-pg18`, 볼륨은 `hindsight-pg:/var/lib/postgresql`(PG18 규칙, 메인 postgres와 같다).
- 키워드 검색은 우선 `native`로 둔다. T6.55 결과가 나쁘면 `pgroonga`(별도 이미지)로 바꾸는 것을 새 ADR로 검토한다.

### 2. compose (T6.47)

- 네트워크 `memory`(`internal: true`)에는 `gateway`, `hindsight`, `hindsight-postgres`만 붙인다. hindsight는 포트를 공개하지 않는다.
- 토큰 두 개(LLM 프록시 토큰, Hindsight API 키)는 **gateway가 처음 기동할 때 만들어 암호화 저장하고**, Meilisearch(ADR 027)처럼 두 컨테이너만 마운트하는 볼륨 `memory-keys`에 파일(0600, UID 1000)로 쓴다.
  hindsight는 파일이 생길 때까지 기다렸다가 환경변수로 넘기고 `start-all.sh`를 exec한다. gateway의 node 사용자와 hindsight 사용자는 모두 UID 1000이다.
- 모델: `hindsight`는 인터넷이 없는 네트워크에 있으므로, `public` 네트워크에 붙은 일회성 서비스 `hindsight-models`(같은 이미지)가 `hs-embed-1`과 `hs-rerank-1`을 볼륨 `hindsight-models`에 받는다.
  `hindsight`는 그 서비스가 성공한 뒤에 `HF_HUB_OFFLINE=1`로 뜬다. 볼륨은 이미지 캐시 경로에 마운트해서, 처음 쓸 때 미리 받아 둔 모델이 볼륨으로 복사되게 한다.
- 끄기: 두 서비스와 일회성 서비스에 `profiles: ["memory"]`를 준다. 메모리를 쓰려면 `COMPOSE_PROFILES=memory`를 설정한다.
  기본으로 켤지 여부는 RAM 실측(약 2.5GB)을 근거로 설치 문서에서 안내한다.

```yaml
hindsight-models:
  profiles: ["memory"]
  image: ghcr.io/vectorize-io/hindsight-api:1.3.1
  restart: "no"
  entrypoint: ["python3", "-c"]
  command:
    - "from sentence_transformers import SentenceTransformer, CrossEncoder; SentenceTransformer('hindsight-ai/hs-embed-1'); CrossEncoder('hindsight-ai/hs-rerank-1')"
  volumes:
    - hindsight-models:/home/hindsight/.cache/huggingface
  networks:
    - public

hindsight:
  profiles: ["memory"]
  image: ghcr.io/vectorize-io/hindsight-api:1.3.1
  restart: unless-stopped
  stop_grace_period: 75s
  command:
    - /bin/bash
    - -c
    - >-
      while [ ! -s /run/desk-memory/llm.token ] || [ ! -s /run/desk-memory/api.key ]; do sleep 1; done;
      export HINDSIGHT_API_LLM_API_KEY="$$(cat /run/desk-memory/llm.token)"
      HINDSIGHT_API_TENANT_API_KEY="$$(cat /run/desk-memory/api.key)";
      exec /app/start-all.sh
  environment:
    HINDSIGHT_API_DATABASE_URL: postgresql://hindsight:${HINDSIGHT_DB_PASSWORD:-hindsight}@hindsight-postgres:5432/hindsight
    HINDSIGHT_API_TENANT_EXTENSION: hindsight_api.extensions.builtin.tenant:ApiKeyTenantExtension
    HINDSIGHT_API_LLM_PROVIDER: openai
    HINDSIGHT_API_LLM_BASE_URL: http://gateway:8090/internal/llm/v1
    HINDSIGHT_API_LLM_MODEL: desk-memory
    HINDSIGHT_API_LLM_MAX_CONCURRENT: "4"
    HINDSIGHT_API_LLM_TIMEOUT: "180"
    HINDSIGHT_API_LLM_VISION: "false"
    HINDSIGHT_API_LLM_CACHE_AFFINITY: none
    HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS: "16384"
    HINDSIGHT_API_SKIP_LLM_VERIFICATION: "true"
    HINDSIGHT_API_EMBEDDINGS_PROVIDER: local
    HINDSIGHT_API_EMBEDDINGS_LOCAL_MODEL: hindsight-ai/hs-embed-1
    HINDSIGHT_API_RERANKER_PROVIDER: local
    HINDSIGHT_API_RERANKER_LOCAL_MODEL: hindsight-ai/hs-rerank-1
    HF_HUB_OFFLINE: "1"
    HINDSIGHT_API_MCP_ENABLED: "false"
    HINDSIGHT_API_ENABLE_KB: "false"
    HINDSIGHT_API_ENABLE_FILE_UPLOAD_API: "false"
    HINDSIGHT_API_LLM_TRACE_ENABLED: "false"
    # 고정하지 않으면 컨테이너 hostname을 쓰는데, 재생성 때마다 바뀌어 'processing'으로 남은 작업이 복구되지 않는다
    HINDSIGHT_API_WORKER_ID: hindsight
  volumes:
    - hindsight-models:/home/hindsight/.cache/huggingface
    - memory-keys:/run/desk-memory:ro
  networks:
    - memory
  healthcheck:
    test:
      [
        "CMD",
        "python3",
        "-m",
        "hindsight_api.http_probe",
        "http://127.0.0.1:8888/health/ready",
        "5",
      ]
    interval: 10s
    timeout: 6s
    retries: 30
    start_period: 300s
  depends_on:
    hindsight-postgres:
      condition: service_healthy
    hindsight-models:
      condition: service_completed_successfully

hindsight-postgres:
  profiles: ["memory"]
  image: pgvector/pgvector:0.8.7-pg18
  restart: unless-stopped
  environment:
    POSTGRES_USER: hindsight
    POSTGRES_PASSWORD: ${HINDSIGHT_DB_PASSWORD:-hindsight}
    POSTGRES_DB: hindsight
  volumes:
    - hindsight-pg:/var/lib/postgresql
  networks:
    - memory
  healthcheck:
    test: ["CMD-SHELL", "pg_isready -U hindsight -d hindsight"]
    interval: 5s
    timeout: 5s
    retries: 20
```

- `gateway`에는 `memory` 네트워크와 `memory-keys` 볼륨(쓰기)을 더하고 `HINDSIGHT_URL=http://hindsight:8888`을 준다.
  gateway는 hindsight에 `depends_on`을 걸지 않는다(프로필이 꺼져 있어도 떠야 한다). 메모리가 꺼져 있거나 준비되지 않았으면 기능을 비활성으로 표시한다.
- 백업(T9.3): `docker compose exec hindsight-postgres pg_dump -U hindsight -Fc hindsight > hindsight.dump`. `hindsight-models`는 다시 받을 수 있으니 백업하지 않는다.

### 3. 인증

- 네트워크 격리(`memory`, internal)와 API 키(`ApiKeyTenantExtension`)를 **둘 다** 쓴다. gateway는 모든 `/v1` 호출에 `Authorization: Bearer <api.key>`를 붙인다.
- 인증 없이 열리는 `/health*`, `/version`, `/metrics`, `/openapi.json`은 격리 네트워크 안에서만 닿으므로 받아들인다.

### 4. gateway 내부 LLM 프록시 (T6.48) 지원 범위

- 리스너는 `memory` 네트워크에서만 받는 `:8090`이고 경로는 `POST /internal/llm/v1/chat/completions`다. 이 경로 말고는 404를 준다.
  `Authorization: Bearer <llm.token>`을 상수 시간으로 비교하고, 틀리면 401(OpenAI 형식 오류)을 준다.
- 요청 zod 스키마:
  - `model: string`(무시하고 `getModel("memory")`를 쓴다).
  - `messages: {role: "system"|"user"|"assistant", content: string}[]`(1개 이상).
  - `max_tokens?: int>0`, `max_completion_tokens?: int>0`. 모델의 출력 상한으로 **잘라서** 쓴다. retain은 16384가 온다.
  - `temperature?: number(0..2)`. `response_format?`은 `{type:"text"}` | `{type:"json_object"}` | `{type:"json_schema", json_schema:{name:string, strict?:boolean, schema:object, description?:string}}`.
  - `stream`이 true이거나 `tools`, `tool_choice`, `functions`, `n>1`이 오면 400으로 바로 실패시킨다(오는 일이 없어야 한다).
  - 무해한 선택 필드 `seed`, `user`, `reasoning_effort`, `service_tier`, `prompt_cache_key`, `top_p`, `stop`는 받아서 무시한다. 그 밖의 키는 거부한다.
- 구조화 출력 매핑:
  - `json_schema`는 AI SDK 구조화 출력(`jsonSchema(schema)`)으로 실행하고, 결과 객체를 `JSON.stringify`해서 `content`로 준다. 스키마에 `$defs`/`$ref`가 들어 있을 수 있다.
  - `json_object`는 텍스트 생성으로 실행한다. 공급자에 JSON 모드가 있으면 켠다. 스키마는 이미 프롬프트에 있고, 검증과 재질문은 Hindsight가 한다.
  - `response_format`이 없으면 일반 텍스트로 생성한다.
- 응답: `{id, object:"chat.completion", created, model, choices:[{index:0, message:{role:"assistant", content}, finish_reason:"stop"|"length"}], usage:{prompt_tokens, completion_tokens, total_tokens}}`.
  출력 상한에 걸리면 반드시 `finish_reason:"length"`를 준다.
- 오류: OpenAI 형식 `{"error":{"message","type","code"}}`.
  - 예산을 넘으면 **429와 `Retry-After: <초>`**(예산 초기화까지)를 준다. 60초보다 길면 Hindsight 워커가 작업을 그때까지 미룬다.
  - 공급자 오류는 502/503(Hindsight가 3번 재시도), 검증 실패는 400이다.
  - 로그와 오류에는 프롬프트 본문과 토큰을 넣지 않는다. 사용량은 `llm_usage`에 용도 `memory`로 기록한다.
- 본문 크기 상한은 2MB다(시스템 프롬프트가 약 17KB, 청크와 재질문 턴이 더해진다).

### 5. 클라이언트와 bank (T6.49)

- `packages/memory`는 위 표의 엔드포인트만 쓴다: bank `PUT`, config `GET`/`PATCH`, bank `DELETE`, retain, recall, reflect, memories list/get/PATCH(무효화), documents list/get/delete, `/health/ready`, `/version`.
  응답은 zod로 검증하고, 모르는 필드는 통과시킨다(Hindsight가 필드를 자주 더한다).
- bank 초기화(기동할 때마다 멱등으로 실행):
  1. `PUT /v1/default/banks/owner` `{"retain_mission": "...", "enable_observations": true}`
  2. `PATCH /v1/default/banks/owner/config` `{"updates":{"memory_defense":{"enabled":true,"rules":[{"on":"sensitive_data","action":"redact"}]}}}`
  3. `GET .../config`로 `overrides.memory_defense.enabled === true`인지 확인한다. 아니면 메모리 기능을 비활성으로 표시한다.
- retain(run이 끝날 때, 작업 큐에서): run 하나를 item 하나로 보낸다. **동기**(`async:false`)로 보내고 HTTP 타임아웃은 300초이며, 실패하면 pg-boss가 재시도한다.
  - `document_id: "run:<runId>"`, `content`: 화자 라벨을 붙인 대화와 도구 호출 요약, `timestamp`: run 종료 시각(ISO), `context: "agent run"`.
  - `metadata: {run_id, tainted: "true"|"false", modules: "<쉼표로 이은 목록>"}`(모두 문자열).
  - `tags`: 오염된 run이면 `["tainted"]`, 아니면 `[]`. 메타데이터로는 recall을 거를 수 없고 observation에는 메타데이터가 없으므로, 오염 여부는 **태그**로 판정한다.
    run ID처럼 값이 많은 태그는 쓰지 않는다(태그 조합마다 observation 범위가 갈린다).
  - 시크릿 마스킹(T1.5)은 `content`, `context`, `metadata` 모두에 **우리가 먼저** 적용한다. Memory Defense는 `content`만 본다.
- recall(run이 시작될 때): `{"query", "max_tokens": <설정값, 기본 2048>, "budget": "mid"}`. 결과 중 `tags`에 `tainted`가 있는 항목이 하나라도 있으면 run을 "외부 콘텐츠를 읽음"으로 표시한다.
- 삭제(UI):
  - 사실 하나는 `PATCH .../memories/{id}` `{"state":"invalidated"}`(되돌릴 수 있는 숨김)로 처리한다.
  - "이 run의 기억 삭제"는 `DELETE .../documents/run:<runId>`(실제 삭제)로 처리한다.
  - 전체 삭제는 `DELETE /v1/default/banks/owner`를 부른 뒤 위 초기화를 다시 한다.
  - 내보내기는 documents와 memories list를 페이지 단위로 읽어 JSON으로 만든다.
- 에이전트 도구에는 PATCH와 DELETE를 쓰는 경로를 만들지 않는다(ADR 032 결정 5 유지).

### 6. ADR 032에서 바뀌는 점

- 032 결정 2의 "UI를 띄우지 않거나 포트를 열지 않는다"는 API 전용 이미지를 쓰는 것으로 해결한다.
- 032 결정 2의 "첫 기동 때 인터넷 필요"는 일회성 `hindsight-models` 서비스로 바꾼다. hindsight 본체는 인터넷이 없는 네트워크에서 돈다.
- 032 결정 3의 지원 범위는 위 결정 4로 확정한다(`json_schema`와 `json_object` 둘 다, tools와 스트리밍은 받지 않음).
- 032 결정 4의 메타데이터 `source`(발화별)는 run 단위 item과 화자 라벨로 바꾼다. `tainted`는 메타데이터와 태그 둘 다에 둔다.

## 결과

- 장점: 공식 이미지 그대로, Hindsight 코드 수정 없이 프록시, 예산, 인증, 격리를 모두 지킬 수 있다. 프록시 범위가 작다(chat/completions, non-streaming, 도구 없음).
- 단점과 비용: 디스크 약 8.7GB(이미지 6.5GB, 모델 볼륨 약 2.1GB, PG 이미지)와 RAM 약 2.5GB가 든다.
  retain 한 번마다 사실 추출 1회, consolidation 1회 이상 LLM 호출이 들고, reflect는 여러 턴을 쓴다.
- 남은 위험:
  - 한국어 키워드(BM25) 검색이 약하다(english 사전). 품질은 T6.55에서 실측하고, 나쁘면 pgroonga로 옮기는 새 ADR을 쓴다.
  - Memory Defense에 한국 PII 패턴(주민번호, 전화번호)이 없다. 우리 마스킹(T1.5)에 의존한다. 또 `metadata`와 `context`는 검사하지 않고 LLM 프롬프트에 들어간다.
  - 기억 하나를 영구 삭제하는 API가 없다(무효화는 DB에 남는다). UI 문구로 "숨김"과 "run 기억 삭제"를 구분한다.
  - 2026-12-03 E2E(목 LLM `e2e/mock-llm`)로 추가 확인한 것:
    - 모델 볼륨을 채운 뒤 `HF_HUB_OFFLINE=1`로 internal 네트워크에서 기동하면 16초 만에 준비되고 recall도 된다.
    - `tags:["tainted"]`로 저장한 사실에서 생긴 observation도 `tags:["tainted"]`를 갖는다(메타데이터는 비어 있다).
    - 문서를 삭제하면 그 문서에서 나온 observation도 지워진다.
    - `hs-embed-1`의 다운로드 크기는 약 247MB다.
  - `pg_dump` 복원은 T6.47에서 실측해 이 ADR의 후속 기록으로 남긴다.
  - ApiKey 비교가 상수 시간이 아니다(격리 네트워크라 받아들임). 공식 응답 모델이 버전마다 필드를 더하므로 zod 스키마는 모르는 필드를 통과시킨다.
- 다시 검토할 조건: Hindsight가 openai provider를 Responses API로 바꾸거나 `tools`를 보내기 시작할 때, RAM이 목표 서버 사양을 넘을 때, T6.55 한국어 품질이 기준에 못 미칠 때.
