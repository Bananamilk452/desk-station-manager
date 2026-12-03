# 031. 에이전트 MCP 클라이언트: 원격(HTTP/SSE)은 gateway, stdio는 terminal 컨테이너

- 상태: 제안
- 날짜: 2026-12-03
- 관련: SPEC 7.10, 7.10.3, 7.12, TASK R17, T6.41~T6.45, T7.13, ADR 029

## 배경

사용자가 에이전트에 외부 MCP 서버 연동을 요청했다. 지원 범위는 **원격 + stdio** (2026-12-03, `docs/decisions.md`).
SPEC은 반대 방향(이 서비스가 MCP 서버가 되는 T9.8)만 다룬다. 이 ADR은 **에이전트가 MCP 클라이언트로서 외부 서버의 도구를 쓰는 것**을 다룬다.

제약: LLM 관련 `@ai-sdk/*`는 `packages/llm` 밖에서 import 금지(lint). gateway 컨테이너는 임의 프로세스를 띄우지 않는다(SPEC 7.12: 사용자 작업 환경은 terminal 컨테이너).
외부 서버가 돌려주는 도구 설명과 결과는 신뢰할 수 없다(도구 설명 인젝션, 서버가 도구를 몰래 바꾸는 "rug pull").

## 조사 결과 (R17, 2026-12-03)

- **`@ai-sdk/mcp`** 2.0.109 (2026-12-02, Apache-2.0, `ai` 7.0.188과 함께 릴리스). 문서: https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools
  - `createMCPClient({ transport })` → `client.tools()`(AI SDK 도구 집합), `client.close()`.
  - 내장 transport 설정: `{ type: 'http' | 'sse', url, headers?, authProvider?, redirect? }`. `redirect` 기본값 `'error'`(리디렉트 거부).
  - stdio: `StdioMCPTransport`(`@ai-sdk/mcp/mcp-stdio`, 로컬 프로세스 실행). **사용자 정의 transport**도 받는다:
    `MCPTransport { start, send(JSONRPCMessage), close, onclose, onerror, onmessage }`.
  - `tools({ schemas })`로 명시한 도구만 가져올 수 있다. OAuth는 `authProvider`(`OAuthClientProvider`, `validateAuthorizationServerURL`로 인가 서버 허용 목록).
  - 오류: `MCPClientError`(`code`, `statusCode`, `url`, `responseBody`). 문서가 `url`/`responseBody`를 가리지 않고 로그에 남기지 말라고 권고한다.
- 사용자 정의 transport로 JSON-RPC를 WebSocket에 실어 terminal 컨테이너의 stdio 프로세스와 잇는 방식은 API상 가능하다. 실제 동작은 7단계 구현 전에 확인한다 `[확인 필요]`.

## 결정

1. **위치**: MCP 클라이언트 래퍼는 `packages/llm`의 `@desk/llm/mcp`에 둔다(`@ai-sdk/mcp` import 규칙 유지). 서버 관리/도구 등록은 agent 모듈이 한다.
2. **저장**: `mcp_servers` 테이블 — `id`, `name`(표시), `slug`(도구 이름용, `[a-z0-9_]{1,24}`), `transport`(`http`|`sse`|`stdio`), `url`, `command`/`args`(stdio),
   `enabled`, `tool_policy`(도구별 on/off/위험도), `tools_snapshot`(이름·설명·입력 스키마), `tools_hash`, `status`/`last_error`(시크릿 제거), 시각.
   헤더 값(API 키, Bearer)과 stdio 환경변수 값은 `secrets`에 암호화 저장하고 테이블에는 키 이름만 둔다.
3. **원격 서버 (6단계)**:
   - `http`(Streamable HTTP)를 기본, `sse`는 레거시 서버용. `redirect: 'error'` 고정.
   - URL은 zod로 검증: `https:`만, 예외는 사설망/localhost의 `http:`(사용자 LAN 서버). compose 내부 서비스 호스트명(`postgres`, `meilisearch`, `radicale`, `terminal`, `kdeconnect`, `docker-proxy` 등)은 거부.
   - 등록/수정/삭제는 재인증(step-up) 후. 감사 로그(값 없이 키 이름만).
   - OAuth가 필요한 서버는 선택 작업(T6.45): `authProvider`를 시크릿 저장소 기반으로 구현, 콜백 `PUBLIC_ORIGIN/api/m/agent/mcp/oauth/callback`, HTTPS에서만(ADR 018과 같은 조건).
4. **stdio 서버 (7단계)**:
   - gateway는 프로세스를 띄우지 않는다. `services/terminal`에 내부 전용 **MCP stdio 브리지**(WS)를 두고, gateway는 사용자 정의 `MCPTransport`로 JSON-RPC를 WS에 실어 보낸다.
   - 브리지는 내부 토큰으로 gateway만 받고, 등록된 서버 ID로만 실행한다(임의 명령을 요청으로 받지 않음: 명령/인자는 DB 등록값, 브리지가 gateway에서 조회).
   - 프로세스는 terminal 사용자 권한/홈(`terminal-home`)에서 돈다. 사용자가 터미널에서 설치한 `npx`/`uvx` 서버를 그대로 쓸 수 있다. 환경변수 시크릿은 실행 시에만 주입한다.
   - 등록/변경은 재인증, 감사 로그. 프로세스 수/메모리/유휴 시간 제한.
5. **도구 등록과 정책**:
   - 이름: `mcp__<slug>__<tool>`(64자 제한, 충돌 시 등록 거부). 설명 앞에 `[MCP: 서버 이름]`을 붙인다.
   - **기본 위험도 `external`**(승인 + 패스키 재인증). 사용자가 도구별로 낮출 수 있다(`read`/`write`, 재인증 + 감사 로그). 서버가 주는 `readOnlyHint` 같은 주석은 표시만 하고 믿지 않는다.
   - 결과는 항상 `<untrusted_content>`로 감싸고 run을 "외부 콘텐츠를 읽음"으로 표시한다(이후 `external`은 항상 승인, SPEC 7.10).
   - **도구 고정(pinning)**: 처음 연결할 때 도구 목록(이름·설명·스키마)을 사용자에게 보여 주고 승인받아 `tools_hash`로 저장한다. 이후 연결에서 해시가 다르면
     바뀐 도구를 끄고 `agent.mcp_changed` 알림을 보낸다. 사용자가 차이를 보고 다시 승인해야 켜진다.
   - 도구별 on/off. 기본은 승인한 도구 전부 on.
6. **수명과 제한**: 서버별 연결 풀(첫 사용 시 연결, 5분 유휴 시 `close`). 연결 실패 시 그 서버 도구만 빠지고 run은 계속(실패를 모델에 알림).
   호출 시간 제한 60초, 결과 크기 100KB(넘치면 자르고 표시), run당 MCP 호출 수 상한. `health()`에 서버 상태 반영.
   오류 메시지/로그에서 `url` 쿼리와 `responseBody`는 지운다.
7. **범위 밖(1차)**: MCP resources/prompts/sampling, 서버가 클라이언트에 요청하는 elicitation. 도구만 쓴다.

## 결과

- 장점: 사용자가 이미 쓰는 MCP 서버(원격 SaaS, 터미널에 설치한 로컬 서버)를 에이전트에 붙일 수 있다. gateway 컨테이너는 계속 임의 코드를 실행하지 않는다.
- 단점: stdio는 terminal 서비스(7단계)가 있어야 한다. 기본 `external` 정책 때문에 승인 횟수가 많을 수 있다(도구별 위험도 조정으로 완화).
- 새 의존성: `@ai-sdk/mcp` 2.0.109 (정확히 고정, `ai`와 같은 릴리스 라인. 구현 PR에서 다시 확인).
- 다시 검토할 조건: AI SDK MCP API가 바뀌거나, 사용자 정의 transport로 stdio 브리지가 안 되면 `@modelcontextprotocol/sdk` 클라이언트를 직접 쓰는 방안을 ADR로 본다.
