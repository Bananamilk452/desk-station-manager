# 14단계 정리: 전체 백업 + 업그레이드 + 배포

완료 기준(TASK 14단계): 빈 서버에 백업 아카이브로 복원한 뒤 로그인해 데이터를 확인한다. 일부러 실패시킨 업그레이드가 이전 이미지와 덤프로 롤백된다.

- Q6 답변(2026-12-08): 백업 저장 위치는 **S3 호환 클라우드**. 업그레이드 실행 주체는 **호스트 스크립트만** (`docs/decisions.md`)
- 백업/복원(R26): [ADR 054](adr/054-backup-restore.md), 운영 문서: [backup.md](backup.md)
- 업그레이드/롤백(R27): [ADR 055](adr/055-upgrade-rollback.md), 운영 문서: [install.md](install.md#업그레이드)

## 확인 방법

| 기준                                                                                                                                | 자동 검증                                                                         | 화면 (`docs/screenshots/phase-14/`) |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------- |
| 🔒 backup 컨테이너: 대상 볼륨 읽기 전용, capability 없음, 쓰기는 staging/캐시/로컬 저장소만, gateway와만 닿는 내부 네트워크         | `compose.test.ts`                                                                 | -                                   |
| 🔒 내부 API: Bearer(상수 시간), 형식 오류에 값 대신 경로만, 백업 스트림 실패 처리                                                   | `services/backup/src/server.test.ts`                                              | -                                   |
| 🔒 저장소 → restic: 자격증명은 환경변수/0600 임시 파일만, 엔드포인트/URL 사용자 정보 거부, SFTP 옵션 주입 방지, 로컬 경로 탈출 거부 | `services/backup/src/repo.test.ts`                                                | `02`, `03`                          |
| 🔒 저장소 등록/변경/삭제 재인증, 응답·감사 로그에 자격증명 없음, secrets 암호화                                                     | `routes/backup.integration.test.ts`                                               | `02`, `03`                          |
| 🔒 백업 암호: 재인증 + 따로 보관 확인, 바꾸면 만든 저장소의 키도 변경                                                               | 통합 테스트, E2E 1                                                                | `01`                                |
| 지금 백업(pg_dump + 볼륨 → S3 mock), 보존 정리, `backup_runs`, 실패 알림, 모니터/위젯 상태                                          | 통합 테스트, E2E 3                                                                | `04`, `05`                          |
| 일부 복원: 스냅샷 탐색, `/Restored/<날짜>/` 또는 원위치, 덮어쓰지 않음, 글롭 문자 이름                                              | `backup/backup.test.ts`(mergeInto), 통합 테스트, E2E 4                            | `06`, `07`                          |
| 단일 아카이브: 평문 매니페스트 + 암호화된 restic 저장소 tar, 내려받기                                                               | 통합 테스트, E2E 5                                                                | `08`, `09`                          |
| 🔒 아카이브 목록 검사: 일반 파일/폴더, restic 구조 이름만, 링크/탈출 거부                                                           | `services/backup/src/archive.test.ts`                                             | -                                   |
| 🔒 전체 복원(웹): 유지보수 모드(API 503), 복원 전 자동 백업, DB 한 트랜잭션, 볼륨 교체, 설치별 토큰 유지, 재시작                    | `backup/backup.test.ts`(maintenance), 통합 테스트, E2E 6                          | `16`, `17`                          |
| 🔒 호환성: 새 버전/갈라진 마이그레이션 거부, 이전 버전은 마이그레이션, 마스터 키 지문                                               | `services/backup/src/compat.test.ts`, `backup/backup.test.ts`                     | `13`                                |
| **빈 서버 → 마법사 "백업에서 복원"(아카이브) → 로그인 → 데이터 확인**, 마법사 잠김                                                  | `e2e/recovery/recovery.spec.ts` (`scripts/recovery-test.sh`, CI "Recovery drill") | `12`~`15`                           |
| 🔒 마이그레이션 전 덤프: 새 설치 제외, 실패하면 멈춤(반쯤 쓴 파일 없음), 이름, 정리                                                 | `upgrade/pre-migrate.test.ts`                                                     | -                                   |
| **고장 난 업그레이드 → 이전 이미지 + 덤프로 롤백, 데이터 유지, `system.upgrade` 실패 기록**                                         | `scripts/upgrade-rollback-test.sh` (CI "Failed upgrade rollback")                 | -                                   |
| 업그레이드 탭: 버전, 새 버전 확인(기본 꺼짐), 명령 안내, 기록 / 설정 탭                                                             | E2E 7                                                                             | `10`, `11`                          |
| CLI 오프라인 복원 (`backup-restore`, 토큰 파일 정리)                                                                                | 로컬에서 수동 확인 (`docs/backup.md` 절차)                                        | -                                   |

E2E: `docker compose -f compose.yaml -f compose.e2e.yaml up -d` 후 `pnpm test:e2e`(phase14는 `chromium-late`의 마지막 spec이다: 웹 전체 복원으로 서버가 다시 시작한다). S3 저장소는 `mock-s3`(Versity S3 Gateway v1.12.0, 메모리)다.

## 구성 요약

- **services/backup**: Node 내부 API(`server.ts`), 작업(`ops.ts`), restic 호출(`run.ts`, `repo.ts`), 아카이브 검사(`archive.ts`), DB 덤프/복원(`pg.ts`), 호환성(`compat.ts`), 오프라인 CLI(`cli/index.ts`), 계약(`contract.ts`, gateway가 함께 쓴다)
- **gateway**
  - `backup/service.ts`(저장소, 암호, 실행, 일부 복원, 내보내기, 일정, 상태), `backup/restore.ts`(전체 복원), `backup/maintenance.ts`(유지보수 모드), `backup/volumes.ts`, `backup/manifest.ts`, `backup/client.ts`
  - `upgrade/pre-migrate.ts`(마이그레이션 전 덤프), `upgrade/updates.ts`(업그레이드 기록, 새 버전 확인), `version.ts`
  - API `/api/backup/*`, `/api/setup/restore/*`, `/api/system/update`, `/api/system/restore-notice`, `/api/system/status`의 `maintenance`/`restoreNotice`, 오류 코드 `MAINTENANCE`(503)
  - CLI `backup`, `db-dumps`, `db-restore`, `upgrade-report`, `maintenance off`
  - 테이블 `backup_targets`, `backup_runs`(0011), 코어 모듈 `system`(`system.upgrade` 알림), 모듈 `backup`(앱, 설정, `backup.failed`)
- **웹**: 백업 앱(개요/저장소/스냅샷/기록/설정/업그레이드), 마법사 "새로 설치 / 백업에서 복원", `/maintenance` 화면, 로그인 화면 복원 안내, 503 MAINTENANCE면 안내 화면으로
- **infra**: compose `backup`, `backup-restore`(restore 프로필), 볼륨 `backup-token`/`backup-staging`/`backup-cache`/`backup-local`/`db-dumps`, 네트워크 `backup`/`backup-egress`, 이미지 `${DESK_IMAGE_PREFIX}-<서비스>:${DESK_VERSION}`, gateway 이미지에 Postgres 18 클라이언트
- **scripts**: `upgrade.sh`, `upgrade-rollback-test.sh`, `recovery-test.sh`. **CI**: backup 이미지, 복구 테스트, 롤백 테스트. **release.yml**: GHCR 멀티 아키텍처 게시

## 새 의존성

- npm: 없음 (backup 서비스는 기존 zod만)
- 이미지: restic 0.20.0(BSD-2, 공식 릴리스 바이너리, SHA-256 고정, 2026-11 릴리스), `postgresql-client-18`(PGDG apt, 서버와 같은 메이저), E2E 전용 `versity/versitygw:v1.12.0`(Apache-2.0, 2026-12 릴리스. MinIO는 커뮤니티 이미지 배포를 멈춰 쓰지 않는다)

## 남은 일 / 다음 단계로 넘긴 것

- 실제 S3 공급자(Backblaze B2, Cloudflare R2)와 NAS SFTP로 하는 최종 확인은 사용자의 테스트 버킷으로 `docs/backup.md` 절차대로 한다(개발 환경은 S3 mock).
- 첫 릴리스 태그(`v0.14.0`)를 밀면 GHCR 이미지가 게시된다. 그 전에는 `DESK_IMAGE_PREFIX`/`DESK_VERSION`을 비우고 로컬 빌드한다.
- `ts-state`는 백업하지 않는다(Tailscale 다시 로그인). 웹 전체 복원은 `kdeconnect-state`를 건너뛴다(CLI로).
- 로컬(Windows) 전체 테스트를 병렬로 돌리면 기존 통합 테스트 몇 개가 부하로 시간 초과가 날 수 있다(단독/`--maxWorkers` 낮추면 통과, 13단계와 같은 현상).
