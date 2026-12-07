# 백업과 복원

전체 백업은 `backup` 컨테이너(restic 0.20.0 + Postgres 18 클라이언트)가 하고, 웹의 **백업** 앱에서 관리한다. 결정 근거: [ADR 054](adr/054-backup-restore.md), 업그레이드/롤백: [ADR 055](adr/055-upgrade-rollback.md).

## 무엇을 백업하나

| 대상                                            | 방식                                |
| ----------------------------------------------- | ----------------------------------- |
| Postgres (`desk`)                               | `pg_dump -Fc`                       |
| 에이전트 메모리 DB (`hindsight`, memory 프로필) | `pg_dump -Fc` (켜져 있고 응답할 때) |
| `config` (마스터 키 `master.key` 포함)          | 볼륨 (읽기 전용 마운트)             |
| `files-data`, `mail-data`, `dav-data`           | 볼륨                                |
| `versions-data` (버전 기록)                     | 볼륨                                |
| `terminal-home`                                 | 볼륨 (`.cache` 제외)                |
| `kdeconnect-state` (선택)                       | 볼륨 (백업 앱 > 설정에서 켠다)      |

**넣지 않는 것**: Meilisearch 인덱스(복원 뒤 자동 재인덱싱), 썸네일 캐시, hindsight 모델, docrunner scratch, 내부 토큰 볼륨, `ts-state`(root 소유라 읽지 않는다. 복원 뒤 `TS_AUTHKEY`로 Tailscale에 다시 로그인).

> ⚠️ `MASTER_KEY` 환경변수나 Docker secret으로 마스터 키를 주면 키는 백업에 들어가지 않는다. 그 키를 따로 보관해야 복원할 수 있다.

## 처음 설정

1. **백업 암호**: 백업 앱 > 개요 > 백업 암호. 12자 이상. 서버에도 암호화해 두지만 **서버가 없어지면 이 암호가 있어야만 복원할 수 있다**. 비밀번호 관리자나 종이에 따로 보관하고 확인란을 체크해야 저장된다. 바꾸면 이미 만든 저장소의 암호도 함께 바뀐다.
2. **저장소**: 백업 앱 > 저장소 > 저장소 추가(본인 확인). 자격증명은 암호화해 저장하고 다시 보여 주지 않는다. "연결 확인"으로 확인한다(새 저장소는 첫 백업 때 만든다).
3. **지금 백업**으로 한 번 돌려 본다. 기본 일정은 매일 03:30(소유자 시간대), 보존은 일 7 / 주 4 / 월 12, 저장소 검사는 매주 일요일 05:15(데이터 5% 읽기). 백업 앱 > 설정에서 바꾼다.

### S3 호환 클라우드 (권장, Q6)

| 항목       | 예                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 엔드포인트 | Backblaze B2 `https://s3.us-west-004.backblazeb2.com`, Cloudflare R2 `https://<계정>.r2.cloudflarestorage.com`, MinIO `https://minio.lan:9000` |
| 버킷       | 미리 만들어 둔다 (없으면 restic이 만들려고 시도한다)                                                                                           |
| 접두사     | 버킷 안 폴더 (`desk`)                                                                                                                          |
| 리전       | B2는 엔드포인트의 리전(`us-west-004`), R2는 `auto`, AWS는 버킷 리전                                                                            |
| 경로 방식  | MinIO 등 자체 호스팅은 켠다. AWS/B2/R2는 꺼도 된다                                                                                             |
| 키         | 그 버킷만 읽고 쓸 수 있는 전용 키를 만든다 (삭제 권한은 `forget --prune`에 필요)                                                               |

### NAS (SFTP)

암호 없는 SSH 키를 만들어(`ssh-keygen -t ed25519 -N "" -f desk-backup`) 공개 키를 NAS 사용자의 `authorized_keys`에 넣고 개인 키를 붙여 넣는다. known_hosts 줄(`ssh-keyscan -p <포트> <호스트>`)을 넣으면 그 키만 믿고, 비우면 처음 접속한 호스트 키를 기억한다.

### 별도 디스크 (로컬)

`.env`에 `BACKUP_LOCAL_DIR=/mnt/backup`을 넣고(`sudo chown 1000:1000 /mnt/backup`) `docker compose up -d`. 저장소 폴더는 그 아래 상대 경로다.

### restic REST 서버

`https://host:8000/desk/`와 (있으면) 사용자 이름/암호.

## 상태와 알림

- 백업 앱 > 개요, 모니터 앱의 "백업" 카드, 대시보드 위젯 "백업 상태"에 마지막 결과(성공/실패, 시각, 스냅샷, 크기)가 나온다.
- 백업/보존 정리/저장소 검사가 실패하면 **백업 실패** 알림(`backup.failed`)이 온다.
- 모든 실행은 백업 앱 > 기록에 남는다.

## 일부 복원

백업 앱 > 스냅샷 > 저장소와 스냅샷 선택 > 폴더를 열고 파일/폴더를 체크 > **꺼내기**(본인 확인).

- 기본은 `/Restored/<날짜>/` 아래에 원래 폴더 구조 그대로 꺼낸다. "원래 위치로"를 고르면 원래 폴더에 넣는다.
- 지금 있는 파일은 덮어쓰지 않는다. 이름이 겹치면 `이름 (2).확장자`로 둔다.
- 메모나 파일 하나는 버전 기록(파일 앱 > 정보 > 버전)이 더 빠르다.

## 단일 아카이브 내보내기

스냅샷 > **아카이브 내보내기** > 내려받기 또는 파일 볼륨 폴더(기본 `/Backups`)에 저장(본인 확인). 결과는 기록 탭에서 내려받는다(서버에는 24시간만 둔다).

아카이브(`desk-backup-<날짜>-<스냅샷>.tar`)는 평문 매니페스트(`desk-archive.json`: 앱 버전, 마이그레이션 수준, 만든 시각, 공개 주소. 키/자격증명 없음)와 그 스냅샷 하나만 든 restic 저장소(`repo/`, 백업 암호로 암호화)로 되어 있다. restic으로 직접 열 수도 있다:

```sh
tar -xf desk-backup-2026-12-08-ea96a32f.tar repo
restic -r repo snapshots
restic -r repo restore latest --target ./out
```

## 전체 복원 (이 서버를 되돌리기)

백업 앱 > 스냅샷 > **전체 복원** > "복원" 입력 > 본인 확인.

1. 누른 순간 **유지보수 모드**: 모든 화면이 안내 화면이 되고 API, DAV(폰 동기화), 공유 링크, 웹훅, 빠른 메모는 잠시 503이다.
2. 지금 상태를 같은 저장소에 **자동으로 백업**한다(실패하면 복원하지 않고 유지보수 모드를 푼다).
3. 스냅샷을 내려받아 버전과 마스터 키를 확인한다.
4. 데이터베이스를 한 트랜잭션으로 복원한다(실패하면 그대로).
5. 설정, 파일, 메일, 캘린더/연락처, 버전 기록, 터미널 홈을 바꾼다. 내부 서비스 토큰은 지금 값을 유지한다.
6. 서버가 다시 시작한다. 이전 버전 백업이면 마이그레이션이 이어서 돈다. 검색 인덱스는 다시 만든다. 백업할 때의 패스워드로 로그인한다.

`kdeconnect-state`는 웹 복원에서 건너뛴다(아래 CLI로).

DB 복원 뒤 단계에서 실패하면 유지보수 모드가 유지되고, 다시 시작해도 "복원이 끝나지 않았습니다" 화면으로 잠긴다. 아래 CLI로 다시 복원한 뒤 `docker compose exec gateway node apps/gateway/src/cli/index.ts maintenance off`.

## CLI 복원 (오프라인)

서비스를 멈추고 쓰기 가능 마운트로 띄우는 `backup-restore`(프로필 `restore`)를 쓴다. 아카이브가 아주 크거나 웹이 뜨지 않을 때.

```sh
cd infra
mkdir -p restore-in && cp ~/desk-backup-2026-12-08-ea96a32f.tar restore-in/
printf '%s' '<백업 암호>' > restore-in/password && chmod 600 restore-in/password
docker compose stop
docker compose up -d postgres          # memory 프로필이면 hindsight-postgres도
docker compose --profile restore run --rm backup-restore restore \
  --archive /restore-in/desk-backup-2026-12-08-ea96a32f.tar --password-file /restore-in/password
docker compose up -d
rm restore-in/password
```

저장소에서 바로(예: S3):

```sh
docker compose --profile restore run --rm \
  -e RESTIC_REPOSITORY=s3:https://s3.us-west-004.backblazeb2.com/<버킷>/desk \
  -e AWS_ACCESS_KEY_ID=... -e AWS_SECRET_ACCESS_KEY=... \
  backup-restore restore --repository --snapshot latest --password-file /restore-in/password
```

`--dry-run`은 꺼내서 버전만 확인하고 멈춘다. CLI 복원은 사이드카가 옛 토큰을 읽지 않게 토큰 파일과 검색 키 파일을 지운다(gateway가 다시 쓴다).

## 새 서버로 옮기기

1. 이전 서버: 백업 앱 > 스냅샷 > 아카이브 내보내기로 아카이브를 받는다(또는 저장소 정보와 백업 암호를 준비한다).
2. 새 서버: [install.md](install.md)대로 띄우고 설치 마법사에서 설정 토큰 → **백업에서 복원**.
   - **아카이브 파일**: 올리면 버전/마스터 키/공개 주소를 먼저 확인해 보여 준다. 백업 암호를 넣고 복원.
   - **백업 저장소**: 저장소 정보 + 백업 암호 → 스냅샷 고르기 → 복원.
3. 서버가 다시 시작하고 로그인 화면이 나온다. **이전 서버의 패스워드나 복구 코드**로 로그인한다.

- 백업이 지금 서버보다 **새 버전**이면 거부한다(서버를 먼저 올린다). 이전 버전이면 복원한 뒤 마이그레이션한다.
- 이전 서버가 `MASTER_KEY` 환경변수를 썼다면 새 서버에도 같은 값을 넣고 띄운 뒤 복원한다. 새 서버에만 `MASTER_KEY`가 있고 키가 다르면 거부한다.
- **공개 주소가 바뀌면 패스키는 쓸 수 없다**(패스키는 주소에 묶인다). 패스워드로 로그인한 뒤 설정에서 패스키를 다시 등록한다. OAuth 리디렉션 URI(Google/Microsoft)와 폰의 DAV 주소도 새 주소로 바꾼다.
- Tailscale(폰 연결)은 `TS_AUTHKEY`로 다시 로그인한다.

## 복구 테스트

복원 절차가 실제로 되는지 분기마다 한 번 확인하기를 권한다. CI는 축소판을 매번 돌린다(`scripts/recovery-test.sh`).

1. 빈 VM(또는 같은 서버의 다른 compose 프로젝트 `docker compose -p desk-drill ...`, 다른 `HTTP_PORT`/`SMB_PORT`)에 같은 버전을 띄운다.
2. 최근 아카이브(또는 저장소 + 백업 암호)로 설치 마법사의 "백업에서 복원"을 한다.
3. 로그인해 확인한다: 최근 메모/파일이 열리는지, 메일 목록, 캘린더 일정, 연락처, 연결된 계정(시크릿이 풀리는지: 메일 동기화가 도는지), 버전 기록, 백업 앱의 저장소 목록.
4. 확인한 뒤 연습 서버를 지운다(`docker compose -p desk-drill down -v`). 연습 서버가 실제 계정에 메일을 보내거나 동기화하지 않게, 확인이 끝나면 바로 지운다.

자동화판:

```sh
docker compose -f infra/compose.yaml -f infra/compose.e2e.yaml build   # 이미지
bash scripts/recovery-test.sh        # 서버 A 백업 → 아카이브 → down -v → 빈 서버 B 복원 → 로그인 → 데이터 확인
bash scripts/upgrade-rollback-test.sh  # 고장 난 업그레이드 → 이전 이미지 + 마이그레이션 전 덤프로 롤백
```
