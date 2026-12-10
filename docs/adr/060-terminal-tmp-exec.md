# 060. 터미널: /tmp tmpfs에서 실행을 허용한다

- 상태: 채택
- 날짜: 2026-12-10
- 관련: SPEC 7.12, TASK T7.1, T7.6, ADR 038, ADR 059

## 배경

terminal 컨테이너에서 OpenCode가 `Failed to open library "/tmp/.bun-1000-….so": failed to map segment from shared object`로 시작하지 못했다.

## 조사 결과

- OpenCode는 Bun 단일 바이너리다. 내장 네이티브 라이브러리(OpenTUI 렌더러)를 `/tmp`에 풀어 `dlopen`한다.
- compose의 `/tmp:rw,nosuid,size=1g`에는 `exec`가 없다. Docker는 `--tmpfs`에 `noexec,nosuid,nodev`를 기본으로 붙이고
  사용자 옵션으로만 덮는다(moby `daemon/oci_linux.go`의 tmpfs 기본 옵션 + `MergeTmpfsOptions`). 그래서 `/tmp`가 noexec였고, 실행 가능한 매핑이 거부됐다.
- 같은 이유로 임시 폴더에서 빌드/실행하는 도구(다른 Bun CLI, node-gyp, pip 빌드, 일부 설치 스크립트)도 실패할 수 있다.
- 홈(`terminal-home` 볼륨)은 이미 실행이 허용되고 사용자가 바이너리를 설치해 쓰는 곳이다(ADR 059). `/tmp`만 noexec로 둬도 막는 공격이 없다.

## 결정

- terminal의 `/tmp`를 `rw,exec,nosuid,nodev,size=1g`로 둔다. `nosuid`/`nodev`는 명시해 유지한다.
- 루트 읽기 전용, `cap_drop: ALL`, `no-new-privileges`는 그대로다. `compose.test.ts`가 `/tmp` 옵션을 확인한다.

## 결과

- 장점: Bun 단일 바이너리와 임시 폴더에서 실행하는 도구가 동작한다.
- 단점: 없다고 본다(실행 가능한 쓰기 위치는 이미 홈에 있었다).
- 다른 서비스의 `/tmp` 옵션은 바꾸지 않는다.
