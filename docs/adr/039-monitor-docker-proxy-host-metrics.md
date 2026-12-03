# 039. monitor: 읽기 전용 docker-socket-proxy + fetch/zod Engine API 클라이언트, 호스트 지표는 /proc 직접 읽기

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.14, TASK T7.8~T7.12, R14

## 배경

SPEC 7.14: Docker API(`dockerode`)로 컨테이너 상태, CPU/메모리, 로그 tail. 호스트 지표는 `systeminformation` 등 `[확인 필요]`(R14).
Docker 소켓은 읽기 전용 프록시로만 접근한다. LLM 비용 요약, 디스크 사용량, 백업 상태 위젯도 둔다.

## 조사 결과 (R14, 2026-12-03)

- **docker-socket-proxy**: `tecnativa/docker-socket-proxy`(HAProxy). 지원 태그는 `lts`/`latest`/`3.4`뿐이고 주간 재빌드되므로 README 권고대로 다이제스트로 고정한다
  (`3.4@sha256:027f9fa5…`, 2026-11-17 빌드). `POST=0`이면 모든 섹션이 GET/HEAD만 된다. 필요한 섹션: `CONTAINERS`(목록/inspect/stats/logs), `INFO`, `SYSTEM`(`/system/df`), `VERSION`.
  주의: `CONTAINERS=1`은 GET `/containers/{id}/archive`(컨테이너 파일 읽기)도 연다. 그래서 프록시는 gateway만 붙는 `monitor` 네트워크(internal)에 둔다.
- **dockerode** 5.0.1: 의존성으로 `docker-modem`(→ `ssh2`, 선택적 네이티브 빌드), `@grpc/grpc-js`, `protobufjs`, `tar-fs`를 끌어온다. 타입(`@types/dockerode` 4.0.2)은 5.x보다 뒤처져 있다.
  우리가 쓰는 것은 HTTP GET 6개(`/version`, `/info`, `/containers/json`, `/containers/{id}/json|stats|logs`, `/system/df`)뿐이다.
- **systeminformation** 5.33.31: 활발히 유지되지만 많은 값을 외부 명령(`df`, `lsblk`, `ps` 등)으로 얻는다. 컨테이너 안에서 필요한 값은
  `/proc/stat`(CPU), `/proc/meminfo`, `/proc/loadavg`, `/proc/uptime`, `statfs`(디스크)로 충분하다.
- **컨테이너 안 정확도**: `/proc/stat`·`/proc/meminfo`·`/proc/loadavg`는 커널 전역 값이라 **호스트 값**이다(Docker Desktop이면 Linux VM의 값).
  cgroup 제한(`mem_limit`)은 반영되지 않는다(lxcfs가 없으므로). 컨테이너별 사용량은 Docker stats(cgroup)로 따로 본다.
  디스크는 볼륨 경로의 `statfs`라 Docker 데이터 디렉터리가 있는 파일시스템 용량이다. 볼륨별 사용량은 `/system/df?type=volume`.

## 결정

1. **compose `docker-proxy`** (T7.8): 위 이미지, `POST=0`, `CONTAINERS/INFO/SYSTEM/VERSION/PING=1`, 나머지(EXEC/AUTH/SECRETS/BUILD/IMAGES/VOLUMES/NETWORKS/EVENTS) 0.
   소켓은 `:ro`로 마운트, `cap_drop: ALL`, `monitor` 네트워크(gateway만). `compose.test.ts`가 "소켓을 마운트하는 서비스는 docker-proxy뿐"을 확인한다.
2. **Engine API 클라이언트** (T7.9): dockerode 대신 `fetch` + zod(`apps/gateway/src/monitor/docker.ts`). GET만 보내고, 리디렉트 거부, 응답을 전부 검증한다.
   CPU%와 메모리는 `docker stats`와 같은 식(precpu 차이 × 코어 수, `usage - inactive_file`). 로그는 TTY가 아니면 8바이트 헤더 다중화를 푼다.
   - 이 compose 프로젝트(`com.docker.compose.project`, 기본 `desk-station`)의 컨테이너만 보여 준다. 로그도 inspect로 프로젝트를 확인한 뒤에만 준다.
   - 로그는 재인증 + 감사 로그(`monitor.logs`). 등록된 시크릿 값(마스터 키, 내부 토큰 등), Bearer 값, 설치 토큰 출력은 가린다. 줄당 4000자, 최대 2000줄.
3. **호스트 지표** (T7.10): `/proc`를 직접 읽는다(`monitor/host.ts`). CPU%는 직전 표본과의 차이(없으면 250ms 간격 두 번). 디스크는 파일/메일/설정/캐시 볼륨 경로의 `statfs`, 같은 장치는 한 번만.
   `/proc`가 없는 환경(Windows 개발)에서는 "읽을 수 없음"으로 표시한다.
4. **위젯** (T7.11): LLM 비용은 `llm.usageSummary("month")`(이번 달 비용, 예산 비율, 차단 여부, 30일 호출/단가 미설정 호출).
   백업은 9단계(T9.3, T9.5)에서 연결한다. 지금은 `configured: false`와 안내 문구를 돌려준다(형식은 확정: `status`, `lastRunAt`, `message`).
5. **모듈 상태** (T7.12): `core.moduleHealth()` 하나로 모아 `/api/modules/health`와 monitor 개요가 같이 쓴다(모듈 `health()` + search/memory/mcp/docrunner/terminal).
6. 화면: `modules/monitor`(개요: 호스트·디스크·Docker·LLM 비용·백업·모듈 상태 / 컨테이너: 상태·health·CPU·메모리·이미지·로그 tail). 15초/10초마다 갱신.

## 결과

- 장점: 네이티브/대형 의존성 없이 필요한 API만 검증된 형태로 쓴다. 프록시가 쓰기 API를 막고, 네트워크로도 gateway만 닿는다.
- 단점: Docker Engine API가 바뀌면 zod 스키마를 고쳐야 한다(필드는 오래된 v1.24부터 같은 이름). 호스트 지표는 cgroup 제한을 모른다.
- 새 의존성: 없음(npm). 이미지: `tecnativa/docker-socket-proxy:3.4`(Apache-2.0, 다이제스트 고정).
- 다시 검토할 조건: 컨테이너 시작/재시작 같은 쓰기 동작이 필요해지면 프록시 섹션을 좁게 열고(ALLOW_RESTARTS) 재인증 + 감사 로그로 감싼다(새 ADR).
