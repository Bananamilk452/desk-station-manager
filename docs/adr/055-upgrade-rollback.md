# 055. 업그레이드와 롤백: 호스트 스크립트, 이미지 고정, 마이그레이션 전 덤프

- 상태: 채택
- 날짜: 2026-12-08
- 관련: SPEC 7.22, 8, TASK T14.11~T14.15, T14.17, R27, ADR 039(읽기 전용 docker-socket-proxy), ADR 054

## 배경

일부러 실패시킨 업그레이드가 이전 이미지와 덤프로 롤백되어야 한다(14단계 완료 기준). Drizzle 마이그레이션은 되돌리기(down)가 없으므로 DB는 덤프 복원이 롤백 수단이다. 업그레이드를 UI에서 시작하려면 Docker 쓰기 권한이 필요하다.

## 조사 결과 (R27, 2026-12-08)

- Docker 소켓에 쓰기 권한이 있는 컨테이너는 사실상 호스트 root다(특권 컨테이너를 띄우거나 호스트 경로를 마운트할 수 있다). docker-socket-proxy로 엔드포인트를 좁혀도 `containers/create` + `start`가 열리면 같은 결과다. 지금은 monitor가 읽기 전용 프록시(POST=0)만 쓴다(ADR 039).
- 이 서비스의 웹 패널은 인터넷에 공개될 수 있고(Q1: 도메인 + HTTPS) 에이전트/자동화가 있다. 웹 세션 탈취가 호스트 장악으로 이어지는 경로를 만들지 않는 편이 낫다.
- compose는 `${A:-${B:-x}}` 중첩 기본값을 지원한다. 로컬 빌드 이미지는 `RepoDigests`가 없으므로 다이제스트만으로는 되돌릴 수 없다. 이미지 ID를 기록하고 원래 이름에 다시 붙이면 GHCR 이미지와 로컬 빌드 둘 다 되돌릴 수 있다.
- drizzle 마이그레이터는 `drizzle.__drizzle_migrations`의 마지막 `created_at`보다 나중인 저널 항목(`when`)을 적용한다. 같은 규칙으로 대기 중인 마이그레이션을 미리 셀 수 있다.
- 실제 확인: `scripts/upgrade-rollback-test.sh`(로컬 Docker)로 새 마이그레이션을 실행한 뒤 죽는 이미지 → 헬스 체크 실패 → 롤백 → 테이블 없음, 데이터 유지, `system.upgrade` 실패 기록.

## 결정

1. **실행 주체는 호스트 스크립트만**(`scripts/upgrade.sh`, 사용자 선호와 같음). 컨테이너에 Docker 쓰기 권한을 주지 않는다. 웹(백업 앱 > 업그레이드)은 지금 버전, 새 버전 확인 결과, 릴리스 노트(텍스트), 실행할 명령, 업그레이드 기록만 보여 준다.
2. **이미지 고정**: 릴리스 워크플로가 `v<semver>` 태그에서 `ghcr.io/<owner>/desk-station-<서비스>:<semver>`를 amd64/arm64로 게시한다(`latest` 없음). 태그와 `apps/gateway`, `services/backup`의 package.json 버전이 같아야 게시한다. compose의 이미지는 `${<서비스>_IMAGE:-${DESK_IMAGE_PREFIX:-desk-station}-<서비스>:${DESK_VERSION:-local}}`: 둘 다 비우면 지금처럼 로컬 빌드.
3. **앱 버전**은 `apps/gateway/package.json`의 version(이미지 안에 있다). `/api/health`와 `/api/system/status`가 낸다.
4. **마이그레이션 전 덤프** 🔒(gateway `main.ts`, 업그레이드 방법과 상관없이): 대기 중인 마이그레이션이 있고 새 설치가 아니면 `pg_dump -Fc`로 `DB_DUMPS_DIR`(`db-dumps` 볼륨)에 `pre-migrate-<이전>-<다음>.dump`를 만든다(`.partial`에 쓴 뒤 이름 바꿈, 같은 이름이 있으면 시각을 붙인다). 이전 버전은 config의 `app-version`(정상 기동 때 기록), 없으면 `m<적용 수>`. **덤프가 실패하면 마이그레이션하지 않고 기동을 멈춘다.** 최근 `PRE_MIGRATE_KEEP`(기본 3)개만 남긴다. gateway 이미지에 `postgresql-client-18`(PGDG)을 넣는다.
5. **업그레이드 절차**(`upgrade.sh <버전>`): 전체 백업(`pnpm cli backup --trigger pre_upgrade`, 켜진 저장소 전부, 실패하면 멈춤, `--skip-backup`) → 서비스별 이미지 이름/ID/다이제스트 기록(`infra/.upgrade/<시각>-<이전>-<다음>/`) → `.env`의 `DESK_VERSION` 변경 → `pull`(`--no-pull`) → `up -d` → 헬스 체크(버전이 맞고 `status: ok`가 `--stable`초(기본 30) 동안 이어져야 성공, 제한 `--health-timeout` 기본 240초).
6. **롤백**: gateway 정지 → `.env` 되돌림 → 기록한 이미지 ID를 원래 이름에 다시 붙임 → 이전 이미지로 `pnpm cli db-dumps`에서 `pre-migrate-<이전>-<다음>` 덤프를 찾아 `pnpm cli db-restore`(사용자 스키마 삭제 + 복원을 한 트랜잭션, ADR 054와 같은 코드) → `pnpm cli upgrade-report --status rolled_back` → `up -d` → 이전 버전 헬스 체크. 덤프가 없으면(스키마를 바꾸기 전에 멈춤) DB는 그대로 둔다.
7. **기록**: gateway가 기동 때 `upgrade-report.json`(스크립트가 남김)이 있으면 그것을, 없고 `app-version`이 바뀌었으면 성공으로 `system.upgrade` 감사 로그와 알림(코어 모듈 `system`)을 남긴다.
8. **새 버전 확인**(선택, 기본 꺼짐, 백업 설정 `updateCheck`): 하루 한 번 `GET https://api.github.com/repos/<DESK_RELEASE_REPO>/releases/latest`(zod 검증, semver 태그만). 새 버전이면 버전마다 한 번 `system.upgrade` 알림. 릴리스 노트는 HTML로 그리지 않고 텍스트로만 보여 준다.

## 결과

- 장점: 웹 세션이나 에이전트로 호스트를 장악할 경로가 없다. 롤백이 이미지와 DB 둘 다 되돌린다. 로컬 빌드와 GHCR 이미지 모두 같은 절차.
- 단점: 업그레이드는 서버에 SSH로 들어가 실행해야 한다. 롤백은 DB만 되돌린다: 새 버전이 파일 볼륨 형식을 바꾸면(지금까지 없음) 전체 백업에서 복원해야 한다(스크립트가 먼저 백업한다).
- 다시 검토할 조건: UI 업그레이드 요구가 커지면 권한을 좁힌 별도 업데이터(예: 고정 명령만 받는 호스트 systemd 서비스)를 새 ADR로.
