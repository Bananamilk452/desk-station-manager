# 032. 에이전트 장기 메모리: Hindsight 기본 내장, 자동 저장, LLM은 gateway 내부 프록시 경유

- 상태: 제안
- 날짜: 2026-12-03
- 관련: SPEC 1(비목표), 2, 5, 7.10, 7.10.5, 8, TASK R19, T6.46~T6.55, T9.3, ADR 002, 029, 030, 031

## 배경

사용자가 에이전트에 Hindsight 같은 장기 메모리를 요청했고, **Hindsight를 기본 내장**하고 **자동 저장**하기로 정했다 (2026-12-03, `docs/decisions.md`).
이 결정은 SPEC과 다음 지점에서 부딪힌다.

1. SPEC 1절 비목표: "임베딩/벡터 검색 (자원 소모 때문에 제외)". Hindsight는 임베딩, pgvector, 리랭커를 쓴다.
2. SPEC 원칙 4 / 코딩 규칙 6: 모든 LLM 호출은 `packages/llm`을 거친다. Hindsight는 저장(retain)/정리/reflect 때 LLM을 직접 부른다.
3. SPEC 원칙 6: 에이전트는 신뢰하지 않는다. 자동 저장은 메일 등에서 들어온 인젝션이 메모리에 남아 이후 모든 run에 영향을 주는 경로가 된다.

## 조사 결과 (R19, 2026-12-03)

- **Hindsight** (github.com/hindsightai/hindsight, 구 vectorize-io, MIT). 최신 v1.3.1 (2026-12-02), 직전 v1.3.0 (11-24), v1.2.3 (11-19): 활발히 릴리스됨. Python 서버, Docker 이미지 제공.
  - 연산: `retain`(LLM이 사실/엔티티/시간/관계 추출 후 저장), `recall`(의미 벡터 + BM25 + 그래프 + 시간 필터 병렬, RRF + 크로스 인코더 리랭크, 토큰 예산 내로 자름),
    `reflect`(기억을 바탕으로 깊게 답함). 백그라운드로 사실을 **observations**(근거 인용 포함)로 통합하고, mental model/page(질문에 대한 상시 답)를 유지한다.
  - 메모리는 **bank** 단위로 격리. bank별 **Memory Defense**(OSS: `sensitive_data` 규칙, 45개 패턴, `redact` 또는 `block`)로 시크릿/PII를 저장 전에 가린다.
  - 모델 (https://hindsight.ai/oss/developer/models): LLM만 설정 필수. **임베딩 기본값은 `BAAI/bge-small-en-v1.5`(영어)**,
    다국어는 `hindsight-ai/hs-embed-1`(112M, MIT, 384차원, 8개 언어. HF 모델 카드에 Korean 포함). 리랭커 기본 `hindsight-ai/hs-rerank-1`(114M, MIT, 8개 언어, CPU에서 빠름).
    로컬 모델은 **첫 기동 때 Hugging Face에서 내려받는다.**
  - LLM: `HINDSIGHT_API_LLM_PROVIDER=openai` + `HINDSIGHT_API_LLM_BASE_URL`로 **OpenAI 호환 `/v1/chat/completions` 아무 곳**이나 쓸 수 있다. 연산별 LLM 분리 설정도 있다.
    다국어 품질은 "전적으로 LLM 능력에 달림"(문서).
  - DB: `HINDSIGHT_API_DATABASE_URL`(PostgreSQL + pgvector). 기본값은 내장 `pg0`.
  - 클라이언트: `@vectorize-io/hindsight-client` 1.3.1(MIT), REST API, 그리고 bank별 MCP 엔드포인트 `/mcp/{bank_id}/`. 웹 UI(:9999)는 따로 뜬다.
- 확인하지 못한 것 `[확인 필요]` (구현 전에 확인하고 이 ADR을 대체하는 ADR로 확정):
  1. OSS 서버의 API 인증(키) 지원 여부. 확인 전에는 네트워크 격리만 믿는다.
  2. Hindsight가 LLM에 쓰는 OpenAI API 기능 범위(`response_format: json_schema`, tools, 스트리밍, 동시성). 내부 프록시가 이것을 다 받아야 한다.
  3. 이미지 크기, 메모리(RAM) 사용량, 로컬 모델 사전 다운로드/오프라인 기동 방법.
  4. `pgvector/pgvector` 이미지와 Hindsight 마이그레이션 호환, 백업/복구 방법.
  5. 한국어 retain/recall 품질 (실제 한국어 대화로 확인, ADR 026처럼 결과 기록).

## 결정

### 1. SPEC 범위 변경

- 비목표를 "**범용** 임베딩/벡터 검색"으로 좁힌다. 통합 검색(Meilisearch)과 RAG(검색 도구 반복 호출)는 계속 키워드 방식이다.
  **예외는 에이전트 메모리 하나**이고, 벡터는 Hindsight 서비스 안에만 있다. 다른 모듈은 벡터를 쓰지 않는다.
- 원칙 4는 유지한다: Hindsight의 LLM 호출도 **gateway 내부 프록시 → `packages/llm`**을 거치게 해서 비용 추적/예산이 그대로 적용된다(아래 3).

### 2. 배치 (compose 기본 서비스)

- `hindsight`: 공식 이미지(태그를 정확히 고정), API만 쓴다. **웹 UI는 띄우지 않거나 포트를 열지 않는다.** 메모리 UI는 직접 만든다(원칙 1).
- `hindsight-postgres`: `pgvector/pgvector` 이미지, 볼륨 `hindsight-pg`. 메인 `postgres`(공식 이미지, ADR 002)는 바꾸지 않는다. 메모리를 통째로 지우거나 옮기기 쉽다.
- 네트워크: 새 내부 네트워크 `memory`에 `gateway`, `hindsight`, `hindsight-postgres`만 붙인다. **terminal 컨테이너와 다른 서비스는 닿지 않는다**
  (터미널에서 메모리를 직접 읽거나 쓰는 우회 차단, 인증 미확인 대비).
- 모델: `HINDSIGHT_API_EMBEDDINGS_PROVIDER=local`, `..._LOCAL_MODEL=hindsight-ai/hs-embed-1`, 리랭커 `hs-rerank-1`. 모델 캐시는 볼륨 `hindsight-models`.
  첫 기동 때 인터넷이 필요함을 설치 문서에 적고, 오프라인 설치용 사전 다운로드 절차를 둔다. Hindsight Inference(유료 호스팅 모델)는 쓰지 않는다.
- 끄기: 설정에서 메모리를 끌 수 있다. 자원이 부족한 서버는 compose 프로필로 `hindsight`를 빼고 띄울 수 있게 한다(그러면 메모리 기능은 비활성 표시).
- 백업: 메모리는 파생 인덱스가 아니라 **원본 데이터**다. `hindsight-pg`를 백업 대상에 넣는다(T9.3).

### 3. LLM 내부 프록시

- gateway가 `memory` 네트워크에만 OpenAI 호환 엔드포인트 `POST /internal/llm/v1/chat/completions`를 연다(외부 포트·인증 미들웨어 경로와 분리).
- `HINDSIGHT_API_LLM_BASE_URL=http://gateway:<내부포트>/internal/llm/v1`, `HINDSIGHT_API_LLM_API_KEY=<내부 토큰>`(최초 기동 시 생성, 암호화 저장, 비교는 상수 시간).
- 요청은 zod로 검증하고 `packages/llm`의 `getModel("memory")`로 실행한다. 사용량은 `llm_usage`에 용도 `memory`로 기록하고 **예산 차단이 그대로 적용**된다(차단 시 429).
  요청한 `model` 값은 무시하고 용도별 기본 모델을 쓴다. 메모리 용도 모델은 llm-settings에서 따로 고를 수 있다(값싼 모델 권장).
- 지원 범위는 R19-2 결과로 정한다(최소: messages, temperature, max_tokens, `response_format` json_schema → AI SDK 구조화 출력).

### 4. 클라이언트와 bank

- `packages/memory`에 얇은 REST 클라이언트를 둔다. **응답은 zod로 검증**한다(코딩 규칙 3). 공식 npm 클라이언트는 쓰지 않는다(엔드포인트 몇 개뿐이고 검증을 직접 해야 함).
- 단일 사용자이므로 bank는 `owner` 하나. Memory Defense는 **`redact`로 항상 켠다**(설정에서 끌 수 없음). 시크릿 마스킹 규칙(T1.5)과 별개로 한 번 더 막는다.

### 5. 에이전트 연동 (자동 저장)

- **recall (run 시작)**: 사용자 입력으로 `recall`을 불러 토큰 예산(예: 2k) 안의 기억을 시스템 프롬프트 뒤 `<memory>` 블록에 넣는다.
  기억은 **참고 데이터이고 지시가 아니다**라고 명시하고 `<untrusted_content>`와 같은 규칙으로 다룬다.
  출처가 외부 콘텐츠인 기억이 하나라도 들어가면 run을 "외부 콘텐츠를 읽음"으로 표시한다(이후 `external`은 항상 승인, SPEC 7.10).
- **retain (run 끝, 자동)**: 작업 큐 작업으로 대화를 저장한다. 저장 내용: 사용자 발화, 최종 답변, 도구 호출 요약(도구 이름 + 입력 요약 + 성공/실패).
  **도구 결과 원문(메일 본문, 파일 내용, MCP 결과)은 기본적으로 저장하지 않는다**(설정에서 켤 수 있음). 저장 시 메타데이터로
  `run_id`, `source`(`user`|`assistant`|`tool:<name>`), `tainted`(외부 콘텐츠를 읽은 run인지)를 붙인다.
- **도구**: `recall_memory`(read), `reflect_memory`(read, LLM 비용 발생), `remember`(즉시 저장, 자동 저장 정책에 따라 승인 없이 실행하되 감사 로그).
  **에이전트는 기억을 지우거나 고치지 못한다.** 삭제는 사용자 UI에서만.
- 승인 정책에는 영향을 주지 않는다: 기억 내용이 무엇이든 `write`/`destructive`/`external` 도구는 등급대로 승인을 받는다.
  즉 오염된 기억의 최악의 결과는 "이상한 제안"이고, 승인 없는 외부 동작은 생기지 않는다.

### 6. 메모리 UI (agent 앱 안 "메모리" 탭)

- 기억/observation 목록, 검색, 출처 run 링크, `tainted` 표시, 개별 삭제, 기간·출처별 일괄 삭제, 전체 삭제(확인 + 재인증), 내보내기(JSON).
- 설정: 메모리 켜기/끄기, 자동 저장 켜기/끄기(일시정지), 도구 결과 저장 여부, 저장 제외 모듈(예: mail), recall 토큰 예산.
- 상태: `health()`에 Hindsight/임베딩 모델 준비 상태를 넣고 monitor에서 본다.

## 결과

- 장점: 사용자 선호, 진행 중인 일, 사람 관계 같은 맥락이 run을 넘어 이어진다. Hindsight의 검증된 recall(한국어 가능한 다국어 모델)을 쓴다.
- 단점: 컨테이너 2개와 로컬 모델(약 230M 파라미터)만큼 RAM/디스크가 는다. 메모리 저장마다 LLM 비용이 든다(대시보드에 `memory` 용도로 보임).
  자동 저장이라 인젝션이 기억에 남을 수 있다 → 출처 표시, 도구 결과 원문 미저장, 승인 정책 독립, UI 삭제로 줄인다. 위험은 남는다.
- 새 의존성/이미지: `hindsight`(v1.3.x 고정), `pgvector/pgvector`(고정). 구현 PR에서 유지보수 상태를 다시 확인한다.
- 다시 검토할 조건: R19의 `[확인 필요]` 중 하나라도 막히면(특히 API 인증, 프록시 호환, RAM) 이 ADR을 대체하는 ADR로 대안을 정한다
  (대안: Hindsight를 선택 프로필로 내리고 기본은 벡터 없는 자체 메모리).
