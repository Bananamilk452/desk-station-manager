# 059. 터미널: root 없이 홈에 설치한 도구가 재시작 뒤에도 남고 모든 실행 경로에서 보이게 한다

- 상태: 채택
- 날짜: 2026-12-10
- 관련: SPEC 7.12, TASK T7.1, T7.6, ADR 038

## 배경

terminal 컨테이너는 sudo가 없고 루트 파일시스템이 읽기 전용이라(ADR 038, T7.6) `apt install`이나 `/usr/local/bin` 설치가 안 된다.
root를 여는 대신 홈(`terminal-home` 볼륨)에 설치하는 도구를 쓰기로 하고, 그 도구가 컨테이너를 다시 띄워도 남고 바로 쓸 수 있어야 한다.

## 조사 결과

- 홈은 named volume이라 재시작, 재생성, 이미지 업그레이드 뒤에도 남는다. 사라지는 곳은 `/tmp`(tmpfs)뿐이다.
- 문제는 PATH였다. mise, pixi, rustup 설치 스크립트는 PATH를 `~/.bashrc`에 덧붙이는데, Debian `~/.bashrc`는 비대화형 셸에서 바로 끝나고,
  `terminal_run`(`bash -lc`), 스킬 스크립트, stdio MCP(셸 없이 spawn)는 terminal 서비스가 넘기는 고정 PATH만 쓴다. 그래서 설치는 남아도 일부 경로에서 명령을 찾지 못했다.
- 기본 설치 위치: mise `~/.local/share/mise`(shims), pixi `~/.pixi/bin`, cargo `~/.cargo/bin`, go `~/go/bin`, uv tool/npm -g/pip --user `~/.local/bin`.
- npm 캐시 기본값은 `~/.npm`이라 백업에 들어간다(백업은 `.cache`만 뺀다).

## 결정

- 이미지 `PATH`에 위 디렉터리를 미리 넣는다. terminal 서비스는 이미 `PATH`를 자식 환경으로 넘기므로 셸, `terminal_run`, 스킬 스크립트, stdio MCP 모두 같은 PATH를 본다.
- `NPM_CONFIG_CACHE=~/.cache/npm`으로 npm 캐시를 백업 제외 경로로 옮기고 자식 환경 허용 목록에 더한다.
- mise/pixi 자체는 이미지에 넣지 않는다(새 의존성 없음). 사용자가 홈에 설치하면 남는다.
- 에이전트의 기본 설치 수단은 pixi다(`pixi global install`, conda-forge의 미리 빌드된 바이너리라 컴파일이 필요 없고 CLI 범위가 넓다).
  `terminal_run` 도구 설명에 적어, pixi가 없으면 공식 설치 스크립트로 먼저 설치하고 conda-forge에 없는 Node CLI만 `npm -g`를 쓰게 한다.
- 시스템 패키지가 꼭 필요하면 `TERMINAL_IMAGE`로 확장 이미지를 쓴다. root/쓰기 가능한 루트 파일시스템은 열지 않는다(ADR 038 유지).

## 결과

- 장점: 격리 수준을 바꾸지 않고 설치한 도구가 재시작 뒤에도 모든 실행 경로에서 보인다.
- 단점: 홈에 설치한 툴체인은 백업 크기를 늘린다. PATH에 아직 없는 디렉터리가 들어 있지만 동작에는 문제없다.
- 다시 검토할 조건: 여기 없는 설치 위치를 쓰는 도구가 흔해지면 PATH를 늘리거나 홈의 env 파일을 읽는 방식을 검토한다.
