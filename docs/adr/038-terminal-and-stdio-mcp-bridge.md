# 038. 터미널: terminal 컨테이너(node-pty WS) + gateway WS 프록시(재인증·1회용 티켓), stdio MCP 브리지, 스킬 스크립트 실행

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.10.2, 7.10.3, 7.12, TASK T7.1~T7.7, T7.13, T7.14, R17, ADR 030, 031, 035

## 배경

SPEC 7.12는 terminal 컨테이너를 사용자의 작업 환경으로 두고 gateway가 인증/재인증 후 WS를 프록시하라고 한다.
ADR 031은 stdio MCP 서버를 gateway가 아니라 terminal 컨테이너에서 실행하고, gateway는 사용자 정의 `MCPTransport`로 JSON-RPC를 WS에 싣도록 했다(`[확인 필요]`, R17).
ADR 030은 스킬 `scripts/`를 7단계 이후 터미널 도구(destructive)로만 실행하게 했다.

## 조사 결과 (R17 마무리, 2026-12-03)

- `@ai-sdk/mcp` 2.0.109의 `MCPTransport`는 `start/send/close` + `onmessage/onclose/onerror` 인터페이스다. 사용자 정의 transport는
  기본으로 레거시 초기화(`initialize`)를 쓴다(`supportsProtocolVersionDiscovery` 미설정). `createMCPClient({ transport: impl })`에 그대로 넣는다.
- WS 텍스트 프레임 하나 = JSON-RPC 메시지 하나로 실어 보내고, 브리지가 stdio(줄 단위)와 잇는 방식이 **동작함을 확인했다**:
  `apps/gateway/src/terminal/terminal.test.ts`(가짜 브리지 너머로 initialize → tools/list → tools/call), E2E 5번(실제 terminal 이미지에서 `node` stdio 서버).
- 그래서 `@modelcontextprotocol/sdk`를 직접 쓰는 대안(ADR 031 "다시 검토할 조건")은 필요 없다.
- `node-pty` 1.1.0(2026-12-01, MIT): win32/darwin 프리빌드만 있고 Linux는 node-gyp로 빌드한다. pnpm 12 내장 node-gyp의 헤더 내려받기가 실패해(`extract needs input or file`)
  Docker 빌드에서는 `npm_config_nodedir=/usr/local`(이미지의 Node 헤더)을 쓴다. `pnpm-workspace.yaml`에서 `node-pty` 빌드를 허용했다.
- `@hono/node-ws` 1.3.2(2026-11-21, MIT): 업그레이드 요청을 `app.request`로 돌려 기존 미들웨어(IP allowlist, 세션)를 그대로 거친다.

## 결정

### 1. terminal 서비스 (`services/terminal`, T7.1, T7.2)

- 이미지: `node:26-trixie-slim` + git, curl, ssh 클라이언트, python3(venv/pip), jq, ripgrep, fd, htop, nano/vim 등. 사용자 `desk`(UID 1000, gateway/samba와 같음), sudo 없음.
- 같은 프로세스가 내부 API를 연다(:7681, 포트 비공개): `WS /pty`, `WS /mcp?server=<id>`, `POST /exec`, `GET /health`. `/health` 외에는 내부 토큰(Bearer, 상수 시간 비교).
- 토큰은 gateway가 만들어 암호화 저장하고 `terminal-token` 볼륨 파일(0600)로 넘긴다. terminal은 파일이 생길 때까지 기다렸다 시작한다.
- 홈(`/home/desk`)은 `terminal-home` 볼륨. `NPM_CONFIG_PREFIX`/`PIP_USER`로 `npm -g`, `pip --user` 설치가 홈 아래로 가서 남는다(OpenCode 등을 직접 설치).
- 파일 볼륨은 기본 미마운트. `infra/compose.terminal-files.yaml`을 더하면 `/home/desk/files`에 보인다(휴지통을 거치지 않음을 문서에 적음).
- 격리: 루트 읽기 전용 + `/tmp` tmpfs, `cap_drop: ALL`, `no-new-privileges`, 메모리/CPU/pids 제한. 네트워크는 `terminal`(gateway와만, internal) + `terminal-egress`(인터넷).
  postgres/meilisearch 등 `internal` 서비스에는 닿지 않는다.
- 자식 프로세스 환경은 고정 목록(PATH, HOME, LANG, TZ, NPM_CONFIG_PREFIX …)만 넘긴다. 서비스 설정(토큰 파일 경로 등)은 넘기지 않는다. tini가 좀비를 거둔다.

### 2. 세션과 WS 프록시 (T7.3~T7.5)

- `POST /api/terminal/sessions`(재인증 필요) → 60초짜리 1회용 티켓(32바이트). 티켓은 **로그인 세션에 묶이고** 한 번 꺼내면 지워진다.
- `GET /api/terminal/ws?ticket=`: 쿠키 세션 + **Origin 확인**(자기 출처/공개 주소만, 브라우저 WS의 CSWSH 방지) + 티켓 → terminal `/pty`에 이어 JSON 프레임을 중계한다.
  브라우저 → terminal 메시지는 zod로 다시 검증한다(`input`은 64KB까지, `resize`).
- 제한: 동시 세션 수(설정, 기본 3, 발급된 티켓 포함), 유휴 타임아웃(설정, 기본 30분), 30초마다 로그인 세션 확인(원격 로그아웃하면 터미널도 닫힘).
  terminal 서비스도 자체 상한(pty 8개)을 둔다.
- 감사 로그: `terminal.session.start`/`terminal.session.end`(길이, 바이트, 끝난 이유), 스포트라이트/에이전트 명령(`terminal.run`, `agent.tool`).
  **키 입력 원문(전체 기록)은 남기지 않는다**: 패스워드/토큰을 터미널에 입력하는 일이 흔해 감사 로그가 시크릿 저장소가 되기 때문이다.
- 프론트: `@xterm/xterm` 6.0.0 + `@xterm/addon-fit` 0.11.0(MIT). 복사/붙여넣기는 Ctrl+Shift+C/V와 도구 막대 버튼.

### 3. 호스트 셸 (T7.6)

- 호스트 셸 직접 접근은 없다: terminal은 Docker 소켓·호스트 경로를 마운트하지 않고 privileged/host 네트워크/pid를 쓰지 않는다.
  `apps/gateway/src/compose.test.ts`가 compose 구성을 검사한다(Docker 소켓은 docker-proxy만, 읽기 전용).

### 4. 스포트라이트 `!`와 에이전트 터미널 도구 (T7.7)

- `!명령` → 확인 창 → 터미널 창(`run`, `rid`)이 열리고 본인 확인 뒤 gateway가 그 한 줄을 입력한다. 명령은 제어 문자를 공백으로 바꿔 한 줄로 만든다.
  같은 `rid`는 한 번만 실행한다(창 배치 복원으로 다시 실행되지 않게).
- `terminal_run`(destructive: 승인 + 패스키 재인증): `bash -lc`로 홈에서 실행, 시간 제한(기본 60초, 최대 600초), 출력 256KB(모델에는 20KB) 제한, 결과는 untrusted.
- 설정 `agentTools`로 끌 수 있고, 터미널을 끄면(`enabled`) 도구도 빠진다.

### 5. 스킬 `scripts/` 실행 (T7.14)

- 실행 경로는 `run_skill_script`(destructive) 하나뿐이다. 켜진(run에 고정된) 스킬의 `scripts/` 아래, 로더가 목록에 올린 일반 파일만(심볼릭 링크 제외).
- gateway가 스킬 디렉터리를 번들(파일 300개, 4MB, 링크 제외, 실경로 확인)로 읽어 `POST /exec`로 보내고, terminal은 호출별 임시 폴더에 풀어
  확장자(.py/.sh/.js/.ts, 그 밖은 shebang)에 맞는 해석기로 셸 없이 실행한다(`SKILL_DIR` 환경변수). 끝나면 지운다.
- 승인 카드에 스크립트 앞부분, 인자, **스크립트/스킬 전체 SHA-256**을 담는다. 승인 뒤 파일이 바뀌면 미리보기 해시가 달라져 실행되지 않는다(ADR 035).

### 6. MCP stdio 브리지 (T7.13)

- 등록: `transport: "stdio"`, `command`, `args`(32개, 줄바꿈 금지), 환경변수(값은 `secrets`에 암호화, 이름만 테이블). 재인증 + 감사 로그.
  `LD_PRELOAD`/`LD_LIBRARY_PATH`/`LD_AUDIT`/`NODE_OPTIONS`는 받지 않는다(브리지도 다시 거른다).
- gateway는 서버 ID만 담아 `WS /mcp?server=<id>`를 연다. **명령은 요청으로 보내지 않는다**: 브리지가 gateway 내부 콜백
  `GET :8091/internal/terminal/mcp/<id>`(terminal 네트워크, 같은 내부 토큰 + 요청한 컨테이너 IP 확인)로 켜진 stdio 서버의 등록값을 받아 실행한다.
- 브리지: `spawn(command, args, { shell: false })`, 홈에서 terminal 사용자 권한, 프로세스 그룹으로 종료. 프로세스 수 8개, 프로세스 그룹 RSS 1GB(/proc 감시),
  유휴 10분, 줄 4MB. stderr는 시크릿이 섞일 수 있어 버린다. 종료 이유는 WS close(4000)로 알린다.
- 도구 고정, 기본 external, untrusted, 호출 제한은 원격 서버와 같다(ADR 031). 풀/유휴 종료(5분)도 같다.

## 결과

- 장점: 재인증한 사용자만 터미널을 열고, 티켓/Origin/세션으로 WS 하이재킹을 막는다. stdio MCP와 스킬 스크립트가 gateway 밖에서 돌아 gateway는 계속 임의 코드를 실행하지 않는다.
- 단점/한계:
  - terminal 컨테이너 안은 하나의 신뢰 영역이다. 셸 사용자는 내부 토큰 파일을 읽을 수 있고, 그 토큰으로 stdio MCP 등록값(환경변수 시크릿 포함)을 조회할 수 있다.
    이 값들은 어차피 같은 사용자 권한의 MCP 프로세스 환경에 들어가므로 새로 열리는 권한은 아니다. 대신 토큰으로는 다른 gateway API를 부를 수 없다.
  - 세션은 WS 연결과 같이 끝난다(재접속 시 새 셸). tmux 같은 세션 유지는 후속.
  - 메모리 상한은 RSS 감시라 짧은 순간 넘을 수 있다. 컨테이너 `mem_limit`이 최종 상한이다.
- 새 의존성(정확히 고정): `node-pty` 1.1.0, `ws` 8.23.1, `@types/ws` 8.18.2, `@hono/node-ws` 1.3.2, `@xterm/xterm` 6.0.0, `@xterm/addon-fit` 0.11.0.
