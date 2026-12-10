# 061. 에이전트 웹 검색 도구 (web_search)

- 상태: 채택
- 날짜: 2026-12-10
- 관련: SPEC 7.10, 7.10.1, ADR 035(에이전트 승인), ADR 049(web_fetch를 에이전트 도구로), ADR 056(아웃바운드 SSRF 방지), ADR 058(오염 시 승인), 조사 R28

## 배경

에이전트는 `web_fetch`로 주소를 아는 공개 페이지만 읽는다. "최신 버전이 뭐야", "이 오류 메시지 찾아봐" 같은 요청은 먼저 검색으로 주소를 찾아야 한다.
지금은 사용자가 주소를 붙여 넣거나 MCP 검색 서버를 직접 등록해야 한다.

요구 사항:

- 어떤 LLM provider를 쓰든 같은 도구로 동작한다 (SPEC 7.9, ADR 034).
- 결과는 외부 콘텐츠다. `<untrusted_content>`, 오염 표시, 감사 로그를 그대로 거친다 (SPEC 7.10).
- 직접 운영(self-hosted)이 기본이고 외부 유료 API는 선택이다.
- 새 npm 의존성 없이 `fetch`와 zod로 구현한다.

## 조사 결과

2026-12-10 확인.

### 후보 비교

| 후보                                                                                                | 방식                     | 비용                          | 판단                                                                                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| SearXNG                                                                                             | 직접 운영 메타검색, JSON | 무료                          | **채택 (기본)**                                                                                                             |
| Exa                                                                                                 | 자체 색인, REST/MCP      | 월 $10 무료 크레딧, 이후 종량 | **채택 (선택)**                                                                                                             |
| Brave Search API, Tavily                                                                            | 상용 검색 API            | 유료/무료 한도 (미확인)       | 보류. 어댑터 구조라 나중에 추가할 수 있다                                                                                   |
| Serper/SerpAPI                                                                                      | Google 결과 스크래핑     | 저렴                          | 제외 (약관 회색지대)                                                                                                        |
| Bing Search API                                                                                     | -                        | -                             | 제외 (2025년 종료)                                                                                                          |
| 공급자 내장 (`openai.tools.webSearch`, `anthropic.tools.webSearch_20260318`, Google `googleSearch`) | provider 서버에서 실행   | 모델 요금                     | 제외. 해당 provider 모델에서만 동작하고, 결과가 우리 도구 실행 경로를 거치지 않아 untrusted/감사/AI 금지 정책을 걸기 어렵다 |

공급자 내장 도구는 Context7 `/vercel/ai` 문서로 확인했다.

### SearXNG (docs.searxng.org 2026.12.6+410179429, Docker Hub `searxng/searxng`)

- 이미지: 롤링 릴리스이고 태그 형식은 `YYYY.M.D-<커밋>`이다. 확인 시점 최신은 `searxng/searxng:2026.12.6-410179429`(amd64/arm64/armv7, 약 100MB).
- 검색 API: `GET /search?q=...&format=json`. 파라미터는 `language`, `pageno`, `time_range`(`day`, `month`, `year`), `safesearch`(0~2), `categories`.
  `settings.yml`의 `search.formats`에 없는 형식을 요청하면 403이다. 기본값은 `[html]`뿐이라 `json`을 추가해야 한다.
- `server:`: `secret_key`(`$SEARXNG_SECRET`), `limiter`(Valkey가 필요하다, `$SEARXNG_LIMITER`), `public_instance`, `image_proxy`.
- 원본 엔진이 CAPTCHA나 429를 돌려주면 엔진을 일정 시간 정지한다(`search.suspended_times`, CAPTCHA는 기본 1일). 그동안 결과 품질이 떨어진다.
- 한국어 결과 품질은 확인하지 않았다. 구현 때 기본 엔진 구성으로 시험한다.

### Exa (exa.ai/docs/reference/search, exa.ai/docs/reference/exa-mcp, exa.ai/pricing)

- REST: `POST https://api.exa.ai/search`. 인증은 `x-api-key` 헤더(또는 `Authorization: Bearer`). OpenAPI 명세는 `exa.ai/docs/exa-spec.yaml`.
  - 요청: `query`(필수), `type`(기본 `auto`, 저가 `lite`), `numResults`(1~100, 기본 10), `startPublishedDate`(ISO 8601),
    `contents.highlights`(`true` 또는 `{ maxCharacters }`), `userLocation`(ISO 3166-1 alpha-2).
  - 응답: `results[]`의 `title`, `url`, `publishedDate`, `highlights[]`와 `costDollars`. 오류는 `{ requestId, error, tag }`이고 401/402(크레딧 소진)/429.
- 가격: Starter 플랜은 결제수단 없이 매월 1일 $10 크레딧으로 다시 채워진다(Lite 약 2,500회). `/search` `lite`는 $4/1k, `auto`는 $7/1k(결과 10개까지).
- 호스팅 MCP `https://mcp.exa.ai/mcp`는 키 없이도 무료 한도(수치 비공개)로 `web_search_exa`를 쓸 수 있다. IPv4 직접 연결만 되고 넘으면 429다.
  OpenCode(`anomalyco/opencode` `packages/core/src/plugin/websearch/exa.ts`)는 이 방식으로 키 없이 `tools/call`을 보내고, 텍스트 결과(`Title:`/`URL:`/`Published:`/`Highlights:`)를 정규식으로 파싱한다.
  키가 있으면 `?exaApiKey=`를 붙이는데, 이것은 문서에 없는 방식이다.

### 코드 현황

- `apps/gateway/src/agent/web-tools.ts`: `web_fetch`(risk/baseRisk `read`, `untrusted: true`, DNS 고정 fetcher, 리다이렉트 재검증).
- `apps/gateway/src/core/index.ts` `toolProvider`: `webTools()`를 코어 도구로 등록한다.
- `infra/compose.yaml`: 서비스별 `internal` 네트워크를 두고, 외부 통신이 필요한 서비스만 `*-egress` 네트워크에 붙인다 (terminal, tailscale, backup).

## 결정

### 도구

- 코어 도구 `web_search`를 `web-tools.ts`에 추가한다. 모듈 매니페스트는 바꾸지 않는다.
  - `risk: "read"`, `baseRisk: "read"`, `untrusted: true`. ADR 058의 `web_fetch`처럼 오염 후에도 자동 실행한다.
  - 입력(zod): `query` 1~400자, `count` 1~10(기본 5), `freshness?`: `day | month | year`(SearXNG `time_range`와 같은 값), `language?`: BCP 47 짧은 코드.
  - 출력: `{ backend, results: [{ title, url, snippet, publishedAt? }] }`.
    URL은 http/https만 남긴다. 요약은 HTML 태그를 지우고 결과당 500자로 자른다.
    본문이 필요하면 `web_fetch`로 읽으라고 도구 설명에 적는다.
  - 제한: 호출당 타임아웃 10초, run당 20회, 응답 본문 1MB.
- 백엔드가 `off`이거나 필요한 설정이 빠졌으면 도구를 등록하지 않는다.

### 백엔드

- 어댑터 인터페이스 `SearchBackend { search(input, signal): Promise<Result[]> }`. 응답은 백엔드별 zod 스키마로 검증한다.
- 설정: `agent` 모듈 설정 `webSearch.backend: "off" | "searxng" | "exa"`. 기본값은 `off`이고 사용자가 고른다. 자동 대체(failover)는 하지 않는다.
- **SearXNG**: `GET {SEARXNG_URL}/search?q&format=json&language&time_range&safesearch=1`.
  `SEARXNG_URL`은 환경변수이고 기본값은 `http://searxng:8080`이다. 사용자 입력 URL이 아니므로 `web_fetch`의 공개망 fetcher를 쓰지 않는다. 리다이렉트는 거부한다.
- **Exa**: API 키가 필수다. 키 없는 MCP 모드는 두지 않는다. 텍스트 파싱이 깨지기 쉽고 무료 한도와 약관을 보장받을 수 없어서다.
  - `POST https://api.exa.ai/search`, `x-api-key` 헤더, 본문 `{ query, type: "auto", numResults: count, contents: { highlights: { maxCharacters: 500 } } }`.
    `freshness`는 `startPublishedDate`(지금 - 1일/30일/365일)로 바꿔 보낸다.
  - 주소는 코드에 고정하고, 키는 주소에 넣지 않는다. 키는 `secrets`에 암호화 저장하고 응답에 넣지 않는다.
  - 오류는 상태 코드와 `tag`만 남긴다. 401은 "키를 확인하세요", 402는 "크레딧 소진", 429는 "잠시 후 다시". 키와 응답 본문은 남기지 않는다.
  - 비용은 응답의 `costDollars`를 run 이벤트에 남긴다. LLM 비용 집계(`llm_usage`)에는 넣지 않는다.
  - 설정 UI의 연결 테스트는 `numResults: 1` 호출 한 번이다. 화면에는 Starter 플랜의 월 $10 무료 크레딧을 안내한다.

### SearXNG 컨테이너

- compose 프로필 `websearch`로 선택 설치한다 (hindsight의 `memory` 프로필과 같은 방식). 이미지는 정확한 태그로 고정한다 (`searxng/searxng:2026.12.6-410179429`).
- 네트워크: `search`(internal, gateway와 searxng만), `search-egress`(searxng의 외부 통신만). gateway는 egress에 붙지 않는다.
- `infra/searxng/settings.yml`을 읽기 전용으로 마운트한다. `use_default_settings: true`와 다음 값을 덮어쓴다.
  - `search.formats: [html, json]`, `search.safe_search: 1`, `search.autocomplete: ""`
  - `server.limiter: false`(gateway만 닿는다, Valkey 불필요), `server.public_instance: false`, `server.image_proxy: false`
- `secret_key`는 `SEARXNG_SECRET` 환경변수로 넣는다. `.env.example`에 생성 방법을 적는다.
- 포트를 공개하지 않고 Caddy에도 연결하지 않는다.

## 결과

- 장점: provider와 관계없이 같은 도구로 동작한다. 기본 구성은 비용 0에 외부 계정이 필요 없다. 기존 untrusted/감사/오염 장치를 그대로 쓴다.
  Exa는 키 하나로 품질 좋은 결과와 발췌를 받는다.
- 단점:
  - SearXNG 품질은 원본 엔진 상황에 달려 있다. 막히면 사용자가 Exa로 바꿔야 한다.
  - 검색어 자체가 외부(원본 엔진이나 Exa)로 나간다. 주입된 지시가 검색어에 데이터를 실어 보낼 수 있다. ADR 058에서 `web_fetch`에 대해 받아들인 위험과 같은 종류다.
    검색어는 감사 로그에 남는다.
  - 컨테이너 하나와 네트워크 두 개가 늘어난다 (선택 프로필).
- 기존 MCP 기능으로 `https://mcp.exa.ai/mcp`를 등록하는 방법도 여전히 쓸 수 있다. 위험도 기본값이 external이라 매번 승인이 필요하다.
- 따라오는 작업: TASK T12.26~T12.29.
- 테스트(🔒): 입력 검증, 결과 URL 필터, 요약 정화와 길이 제한, 키가 오류/응답/로그에 없음, untrusted 감싸기, run당 호출 수 제한, 백엔드 `off`이면 도구 미등록,
  SearXNG 리다이렉트 거부, Exa 401/402/429 메시지.
- 다시 검토할 조건: 에이전트가 검색 뒤 대부분 `web_fetch`를 부르면 Exa `contents.text`를 쓰는 것을 검토한다.
  검색어로 데이터가 새는 사례가 생기면 ADR 058과 함께 오염 후 승인으로 올린다.
  다른 상용 백엔드를 추가할 때는 이 ADR을 대체하지 않고 어댑터만 추가한다(설정 값이 늘어날 뿐이다).
