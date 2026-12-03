# 7단계 정리: terminal + monitor (+ stdio MCP, 스킬 스크립트)

완료 기준(TASK/SPEC 9절): 재인증 후 터미널을 열고, 컨테이너 상태를 확인한다. terminal에서 실행되는 stdio MCP 도구를 호출한다.

- 터미널, WS 프록시, 에이전트 터미널 도구, 스킬 스크립트, stdio MCP 브리지: [ADR 038](adr/038-terminal-and-stdio-mcp-bridge.md) (R17 마무리)
- monitor, docker-socket-proxy, 호스트 지표: [ADR 039](adr/039-monitor-docker-proxy-host-metrics.md) (R14)

## 확인 방법

| 기준                                                                                               | 자동 검증                                                                                    | 화면 (`docs/screenshots/phase-7/`) |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------- |
| 재인증 후 터미널(xterm.js) → 실제 셸, git/node, 루트 읽기 전용, Docker 소켓 없음                   | `e2e/phase7.spec.ts` 1번, `services/terminal/src/server.test.ts`                             | `01`                               |
| 🔒 WS: 쿠키 세션 + 같은 출처 + 1회용 티켓(세션에 묶임), 재인증 필요, 동시 수/유휴/로그아웃 시 닫힘 | `terminal.integration.test.ts`, `terminal/terminal.test.ts`                                  | -                                  |
| 스포트라이트 `!명령` → 확인 → 터미널에서 실행, 감사 로그                                           | E2E 2번                                                                                      | -                                  |
| 🔒 에이전트 `terminal_run`(destructive): 승인 + 본인 확인 후에만                                   | E2E 3번, `terminal-tools.test.ts`                                                            | `02`                               |
| 🔒 스킬 `scripts/`는 `run_skill_script`로만, 승인 카드에 스크립트/스킬 SHA-256                     | E2E 4번, `terminal-tools.test.ts`(경로 탈출/링크/켜지지 않은 스킬), terminal `exec` 테스트   | `03`                               |
| 🔒 stdio MCP: 등록값만 실행(브리지가 gateway 콜백으로 조회), 환경변수 시크릿 주입, 호출 승인       | E2E 5번(실제 terminal 이미지 + `node` stdio 서버), `terminal.test.ts`(R17), `server.test.ts` | `04`                               |
| monitor 개요: 호스트 CPU/메모리/부하, 디스크·볼륨, Docker, LLM 비용, 백업, 모듈 상태               | E2E 6번, `monitor.test.ts`                                                                   | `05`                               |
| monitor 컨테이너: 상태/health/CPU/메모리, 🔒 로그 tail(재인증, 프로젝트 확인, 시크릿 가림)         | E2E 6번, `monitor.test.ts`, `terminal.integration.test.ts`                                   | `06`, `07`                         |
| 🔒 호스트 셸 접근 없음, Docker 소켓은 읽기 전용 프록시만                                           | `compose.test.ts`                                                                            | -                                  |

통합 테스트(DB): `TEST_DATABASE_URL=postgres://desk:desk@localhost:5432/desk pnpm test`.

E2E는 1 → 7단계 순서로 돈다(7단계만 다시 돌릴 때는 `pnpm exec playwright test e2e/phase7.spec.ts`). 목 LLM에 7단계 시나리오(터미널/스킬 스크립트/stdio)가 있고,
stdio MCP 서버는 `e2e/mock-mcp-stdio`를 `compose.e2e.yaml`이 terminal 컨테이너에 읽기 전용으로 마운트한다.

## 구성 요약

- **services/terminal** (T7.1, T7.2, T7.13, T7.14): `node:26-trixie-slim` + CLI 도구, 사용자 `desk`(UID 1000), 홈 볼륨, 루트 읽기 전용, `cap_drop: ALL`.
  `WS /pty`(node-pty), `WS /mcp`(stdio 브리지), `POST /exec`(명령 한 줄/스킬 스크립트), 내부 토큰. 네트워크는 `terminal`(gateway만) + `terminal-egress`.
- **gateway terminal** (T7.3~T7.5, T7.7): `/api/terminal`(상태, 티켓 발급(재인증), WS), `@hono/node-ws`, 1회용 티켓 + Origin 검사, 유휴/동시 수/로그아웃 감시, 감사 로그.
  내부 콜백 `:8091/internal/terminal/mcp/:id`(terminal 네트워크, 토큰 + 컨테이너 IP).
- **에이전트**: `terminal_run`, `run_skill_script`(둘 다 destructive, untrusted), `load_skill`이 `scripts` 목록을 알려 준다.
  MCP 관리자에 stdio(`command`/`args`/환경변수 시크릿) + 사용자 정의 WS transport.
- **monitor** (T7.8~T7.12): compose `docker-proxy`(다이제스트 고정, GET만), `/api/monitor`(개요/컨테이너/로그), `/proc` 호스트 지표, `core.moduleHealth()`.
- **화면**: 터미널 앱(xterm.js, 복사/붙여넣기, 다시 연결), 모니터 앱(개요/컨테이너/로그), 에이전트 MCP 탭 stdio 등록, 스포트라이트 `!` 실행.

## 새 의존성/이미지

| 패키지/이미지                      | 버전                  | 라이선스   | 이유                                                      |
| ---------------------------------- | --------------------- | ---------- | --------------------------------------------------------- |
| `node-pty`                         | 1.1.0                 | MIT        | SPEC 지정 (pty). 2026-12-01 릴리스, Microsoft 유지보수    |
| `ws`, `@types/ws`                  | 8.23.1, 8.18.2        | MIT        | terminal WS 서버, gateway → terminal WS 클라이언트        |
| `@hono/node-ws`                    | 1.3.2                 | MIT        | SPEC 지정 (gateway WS). 업그레이드도 기존 미들웨어를 거침 |
| `@xterm/xterm`, `@xterm/addon-fit` | 6.0.0, 0.11.0         | MIT        | SPEC 지정 (xterm.js)                                      |
| `tecnativa/docker-socket-proxy`    | 3.4 (다이제스트 고정) | Apache-2.0 | SPEC 지정 (읽기 전용 Docker API)                          |
| dockerode, systeminformation       | 쓰지 않음             | -          | ADR 039 (fetch + zod, /proc 직접)                         |

## 남은 일 / 다음 단계로 넘긴 것

- 백업 상태 위젯은 형식만 있고 값은 9단계(T9.3, T9.5)에서 연결한다(지금은 "미구성").
- 터미널 세션은 WS 연결과 함께 끝난다. 다시 붙는 세션(tmux 등)은 후속.
- 터미널 키 입력 전체 기록은 남기지 않는다(시크릿 보호, ADR 038). 시작/끝/명령(스포트라이트·에이전트)만 감사 로그에 있다.
- 컨테이너 재시작 같은 쓰기 동작은 넣지 않았다(프록시 POST 금지).
