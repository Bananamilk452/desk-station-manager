# 003. 작업 큐: pg-boss

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 3절, 4절, TASK R3, T0.19

## 배경

SPEC은 Redis 없이 Postgres 기반 작업 큐로 pg-boss를 쓰되, 유지보수 상태를 확인하라고 했다.

## 조사 결과 (2026-12-02)

- 최신 버전 **12.40.1** (2026-12-01 릴리스). 그 전 12.40.0은 2026-11-25. 릴리스가 매주 수준으로 나온다.
- 저장소 timgit/pg-boss는 활발히 관리된다. 공식 대시보드 패키지(`@pg-boss/dashboard`)와 CLI도 같이 릴리스된다.
- 요구 사항: Node `>=22.12.0`, 의존성은 `pg`, `cron-parser` 등. 우리 런타임(Node 26 LTS)과 맞는다.
- 필요한 기능을 모두 제공한다: 큐 생성, `send`/`work`, cron 스케줄(`schedule`), 지연 실행, 재시도, graceful `stop()`, 선택적 LISTEN/NOTIFY(`useListenNotify`)로 지연 시간 줄이기.
- 대안으로 graphile-worker도 있지만 pg-boss가 SPEC과 맞고 유지보수 상태도 좋아서 더 비교하지 않았다.

## 결정

- pg-boss 12.x를 쓴다. 테이블은 같은 DB의 `pgboss` 스키마에 둔다.
- 처음에는 gateway 프로세스 안에서 워커를 같이 시작한다 (`apps/gateway/src/jobs/queue.ts`). 부하가 생기면 같은 이미지로 `worker` 서비스를 분리한다 (SPEC 4절).
- 동작 확인용으로 `system.ping` 큐를 등록하고, 큐 상태를 `/api/health`의 `checks.queue`로 노출한다.

## 결과

- 최초 `start()` 때 스키마를 만들므로 DB 사용자에게 스키마 생성 권한이 필요하다 (compose의 `desk` 사용자는 DB 소유자라서 문제없다).
- 장시간 작업(파일 복사, 에이전트 실행)의 취소/진행률은 1단계 이후 pg-boss 위에 따로 만든다.
