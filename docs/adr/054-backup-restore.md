# 054. 전체 백업과 복원: restic 컨테이너, 백업 암호, 단일 아카이브, 복원 범위

- 상태: 채택
- 날짜: 2026-12-08
- 관련: SPEC 5.3, 6.2, 7.22, 8, TASK T14.1~T14.10, R26, Q6, ADR 033(docrunner 패턴), ADR 039(monitor 상태 형식), ADR 046(버전 저장소)

## 배경

빈 서버에 백업으로 복원한 뒤 로그인해 데이터를 확인할 수 있어야 한다(14단계 완료 기준). 대상은 Postgres, hindsight-pg(켜져 있으면), config(마스터 키 포함), files, mail, dav, versions-data, terminal-home, (선택) kdeconnect-state, ts-state다. Q6 답변(2026-12-08): 백업 저장 위치는 **S3 호환 클라우드**다. 네 종류(로컬/SFTP/S3 호환/REST)를 모두 지원하되 검증과 문서 기본값은 S3 호환에 맞춘다.

## 조사 결과 (R26, 2026-12-08)

- restic 0.20.0(2026-11-19). 공식 릴리스 바이너리 + `SHA256SUMS`(amd64 `0ccd9fa7…`, arm64 `1188dade…`). <https://github.com/restic/restic/releases/tag/v0.20.0>
- 자격증명은 환경변수로 줄 수 있다: `RESTIC_PASSWORD`, `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_DEFAULT_REGION`, `RESTIC_REST_USERNAME`/`RESTIC_REST_PASSWORD`. S3 호환은 `s3:https://<엔드포인트>/<버킷>/<접두사>`, `-o s3.bucket-lookup=path|dns`, `-o s3.region`. SFTP 인자는 `-o sftp.args`. (restic 문서 `030_preparing_a_new_repo`, `075_scripting`)
- 종료 코드: 10 저장소 없음, 11 잠김, 12 암호 틀림(0.17.1+), 3 일부 파일 못 읽음. `cat config`로 저장소 유무를 확인한다.
- `restore <snap>:<subfolder> --include`, `ls --json`(노드의 `path`는 스냅샷 안 절대 경로), `backup --json`(summary의 `snapshot_id`), `copy --from-repo`, `init --from-repo --copy-chunker-params`.
- 실제로 확인(Docker, restic 0.20.0 + Versity S3 Gateway v1.12.0 + postgres:18): 저장소 생성/암호 틀림 판별, 백업, `ls`, 글롭 문자가 든 이름의 일부 복원(`--include` 이스케이프), 전체 꺼내기, 스냅샷 하나만 새 저장소로 `copy` → tar, 아카이브 열기, `pg_restore` 복원(덤프에 없는 새 테이블이 지워지는지).
- 대상 볼륨은 모두 UID 1000 소유다(gateway, samba, radicale, terminal, kdeconnect가 같은 UID). ts-state만 root 소유.
- 실행 중인 서비스 위에서 복원: Postgres는 `pg_restore`를 **한 트랜잭션**으로(스키마 삭제 + 복원 스크립트 | `psql --single-transaction`) 하면 실패해도 그대로다. 파일 볼륨은 쓰는 쪽(gateway 동기화, 버전 감시, 검색, 폰 연결, 터미널)을 멈추면 바꿀 수 있다. 사이드카(docrunner, terminal, kdeconnect, hindsight, meilisearch)는 **시작할 때 읽은 내부 토큰/키를 계속 쓴다**: 복원한 DB의 토큰으로 바꾸면 연결이 끊긴다. samba는 같은 파일 볼륨을 본다(내용이 바뀌는 것뿐이라 재시작이 필요 없다).

## 결정

### 구조

1. `services/backup` 이미지: `node:26-trixie-slim` + restic 0.20.0(아키텍처별 SHA-256 확인) + `postgresql-client-18`(PGDG) + openssh-client + tar. **UID 1000으로, capability 없이**, 루트 읽기 전용, `/tmp`는 tmpfs. 대상 볼륨은 `/backup-src/<id>`에 **읽기 전용**. 쓸 수 있는 곳은 `/staging`(gateway와 공유하는 작업 공간), `/cache`(restic 캐시, known_hosts), `/backup-local`(로컬 저장소, `BACKUP_LOCAL_DIR`)뿐.
2. 내부 API(`backup` 네트워크: gateway + backup만, 포트 비공개). docrunner와 같이 gateway가 만든 토큰 파일을 `Authorization: Bearer`로 확인(상수 시간). 요청/응답은 `@desk/backup/contract`의 zod 스키마를 양쪽이 같이 쓴다. 저장소를 바꾸는 작업은 한 번에 하나(겹치면 409 BUSY). 백업은 NDJSON으로 진행률을 보낸다.
3. DB 접속 정보는 compose가 backup 컨테이너에 준 `DATABASE_URL`/`HINDSIGHT_DATABASE_URL`에서만 온다(gateway가 보내지 않는다). 비밀번호는 `PGPASSWORD`로만.
4. 네트워크: `backup`(내부 API), `internal`(postgres), `memory`(hindsight-postgres), `backup-egress`(외부 저장소).
5. 실행은 gateway 코어(`apps/gateway/src/backup`), 화면은 `modules/backup`(앱, 설정, `backup.failed` 알림). 정기 실행은 pg-boss 일정(`backup.tick`, `backup.check`, `backup.sweep`)이 시작만 하고, 실제 작업은 gateway 안에서 하나씩 이어 돈다(pg-boss 만료/재시도에 묶이지 않게). 진행 중이던 run은 gateway가 다시 뜨면 실패로 표시한다.

### 저장소와 백업 암호 🔒

- `backup_targets`(0011): 종류(`s3`/`sftp`/`local`/`rest`, CHECK), 자격증명을 뺀 설정, 켜짐, 초기화/연결 확인 시각. 자격증명은 `secrets`의 `backup.target.<id>`(마스터 키 암호화). 응답에는 저장 여부만. 수정 때 비우면 그대로. 종류는 바꿀 수 없다. 위치가 바뀌면 초기화 표시를 지운다. 등록/변경/삭제는 **재인증**, 감사 로그(값 없음). 10개까지.
- 저장소 주소에는 자격증명을 넣지 않는다(엔드포인트/REST URL의 사용자 정보는 거부). 자격증명은 restic 환경변수나 호출 동안만 있는 0600 임시 파일(SFTP 개인 키, known_hosts)로만 넘긴다. restic 출력에서 비밀 값을 가린다. SFTP는 `BatchMode=yes`, `IdentitiesOnly`, known_hosts를 주면 `StrictHostKeyChecking=yes`, 아니면 `accept-new`(호스트 키를 캐시에 기억). 호스트/사용자 이름은 형식 검사로 ssh 옵션 주입을 막는다.
- **백업 암호**(`backup.password`) 하나를 모든 저장소에 쓴다. 설정/변경은 재인증 + "서버 밖에 따로 보관했다" 확인(`confirmStored: true`)이 있어야 한다. 바꾸면 이미 만든 저장소마다 `restic key passwd`를 하고, 하나라도 실패하면 앞에서 바꾼 것을 되돌린다.
- 마스터 키는 config 볼륨의 `master.key`로 백업에 들어가고 백업 암호로 보호된다. `MASTER_KEY` 환경변수/Docker secret을 쓰면 **백업에 키가 없다**: 백업 앱이 경고하고, 매니페스트에 출처와 **지문**(HMAC-SHA256, 키 아님)을 남긴다.

### 백업 내용

- 순서: `pg_dump -Fc --no-owner --no-privileges`(desk, hindsight는 memory 프로필이 켜져 응답할 때만) → 매니페스트 → `restic backup --host desk-station --tag desk,<auto|manual|pre-restore|pre-upgrade|cli>`.
- 스냅샷 경로: `/backup-src/<볼륨>/…`, `/staging/.work/db/{desk,hindsight}.dump`, `/staging/.work/desk-backup.json`.
- 기본 대상: config, files, mail, dav, versions, terminal-home. 선택: kdeconnect-state. **제외**: Meilisearch(파생 인덱스, 복원 뒤 재인덱싱), 썸네일 캐시, hindsight 모델, docrunner scratch, 내부 토큰 볼륨, terminal-home의 `.cache`, **ts-state**(root 소유라 UID 1000으로 읽을 수 없다. 복원 뒤 `TS_AUTHKEY`로 다시 로그인).
- 매니페스트: 형식 1, 앱 버전, 마이그레이션 수준(저널 항목 수 + 마지막 태그), 만든 시각, 공개 주소, 마스터 키 출처/지문, 대상 볼륨, 포함한 DB.
- 정기 실행(기본 `30 3 * * *`, 소유자 시간대), 백업 뒤 `forget --group-by host --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune`, 주 1회 `check --read-data-subset=5%`. 실패하면 `backup.failed` 알림. 상태는 `backup_runs`(0011)와 ADR 039 형식(`configured/status/lastRunAt/message`)으로 monitor와 대시보드 위젯에 낸다.

### 단일 아카이브 (T14.9)

- **압축하지 않은 tar** 하나: `desk-archive.json`(평문 매니페스트 + 스냅샷 ID/시각/내보낸 시각, 키·자격증명 없음) + `repo/`(스냅샷 **하나만** `init --copy-chunker-params` + `copy`로 옮긴 restic 저장소). 암호화는 restic 저장소 암호화(AES-256-CTR + Poly1305, scrypt KDF, 같은 백업 암호)를 그대로 쓴다. 자체 암호화 형식이나 age(대화형 암호 입력)는 쓰지 않는다.
- 평문 매니페스트는 암호 없이 버전을 먼저 확인하기 위한 것이다. 복원은 스냅샷 안의 `desk-backup.json`을 다시 검사한다(권위 있는 값).
- 업로드한 아카이브는 풀기 전에 `tar --list --verbose`를 한 줄씩 검사한다 🔒: 일반 파일/폴더만(링크·하드링크·장치 거부), 이름은 restic 저장소 구조 정규식만(`..`, 절대 경로, 공백 거부), 매니페스트 64KB 이하. 풀 때는 `--no-same-owner --no-same-permissions`.
- 내려받기용 아카이브는 staging에 `exportRetentionHours`(기본 24)만 둔다. 파일 볼륨 폴더로 저장할 수도 있다(다음 백업에 함께 들어간다).

### 복원 (T14.7, T14.8, T14.10)

- **일부 복원**: 파일 볼륨만. `restore <snap>:/backup-src/files/<부모> --include /<이스케이프한 이름>`으로 staging에 꺼낸 뒤 gateway가 `/Restored/<소유자 시간대 날짜>/`(기본) 또는 원래 위치로 **합친다**: 덮어쓰지 않고 `이름 (2).ext`, 심볼릭 링크/특수 파일은 건너뛴다. 재인증, 감사 로그. 노트/파일 하나는 버전 기록(ADR 046)을 먼저 쓴다.
- **전체 복원(웹)**: 재인증 + "복원" 입력 → 누른 순간 **유지보수 모드**(웹은 안내 화면, API/DAV/공유/웹훅/빠른 메모는 503 `MAINTENANCE`, pg-boss 워커 정지) → **같은 저장소에 복원 전 자동 백업**(실패하면 멈춘다) → 스냅샷 전체를 staging에 꺼냄 → 버전/마스터 키 호환성 확인 → DB(desk, hindsight) 한 트랜잭션 복원 → 여기부터 되돌릴 수 없으므로 쓰는 쪽(모듈 동기화, 버전 감시, 검색, 폰 연결, 터미널)을 멈춤 → gateway가 마운트한 볼륨(config, files, mail, versions, dav, terminal-home) 내용을 바꿈(config는 마지막, 유지보수 표시를 다시 씀) → **설치별 내부 토큰/키**(docrunner, terminal, kdeconnect, hindsight 2개, meilisearch, backup)는 지금 값을 복원된 마스터 키로 다시 암호화해 넣음(사이드카가 시작할 때 읽은 값과 맞춘다) → 안내 파일(`restore-notice.json`) → 프로세스 종료, compose(`restart: unless-stopped`)가 다시 띄운다 → 이전 버전 백업이면 마이그레이션이 앞으로 돌고(그 전에 덤프, ADR 055), 첫 기동에 검색 재인덱싱.
  - DB 복원 전 실패: 유지보수 모드를 풀고 데이터는 그대로. DB 복원 뒤 실패: 유지보수 모드를 유지(`maintenance.json`). 이 상태로 gateway가 다시 뜨면 "복원 중단"으로 잠그고 CLI 복원을 안내한다.
  - gateway가 dav, terminal-home을 쓰기 가능으로 마운트하는 것은 복원 때문이다(평소에는 쓰지 않는다). kdeconnect-state는 웹 복원에서 건너뛰고 CLI로만.
- **전체 복원(CLI, 오프라인)**: `backup-restore` 서비스(`restore` 프로필, 같은 이미지, 대상 볼륨 쓰기 가능). 서비스를 멈추고 postgres만 띄운 뒤 `docker compose --profile restore run --rm backup-restore restore --archive … | --repository`. 같은 호환성 검사, DB 복원, 볼륨 교체, 그리고 **토큰 파일과 검색 키 파일을 지운다**(gateway가 복원된 시크릿으로 다시 쓰고 사이드카는 그것을 기다린다).
- **설치 마법사 "백업에서 복원"**: 설정 토큰 다음에 "새로 설치 / 백업에서 복원"(backup 서비스가 있을 때만). 아카이브 업로드(스트리밍, `BACKUP_UPLOAD_MAX_GB` 기본 50, `wx` 0600) 또는 저장소 연결 + 백업 암호 → 요약(버전, 호환성, 마스터 키, 공개 주소 변경) → 위 전체 복원과 같은 흐름(복원 전 백업은 없다: 빈 서버). 복원한 DB에 설치 완료 표시가 있으므로 다시 뜨면 마법사는 410으로 잠긴다. 로그인 화면이 복원 안내와, 공개 주소가 바뀌었으면 패스키를 쓸 수 없으니 패스워드/복구 코드로 로그인하라는 안내를 보여 준다.
- **호환성** 🔒: 백업의 마이그레이션 수가 더 많거나 앱 버전이 더 새로우면 거부, 같은 순번의 태그가 다르면(갈라진 빌드) 거부, 이전 버전이면 복원 뒤 마이그레이션. **마스터 키**: 지금 서버가 환경변수/Docker secret 키면 지문이 같아야 하고(환경변수가 config 파일보다 우선), 백업한 서버가 환경변수 키를 썼으면 같은 키를 환경변수로 준 뒤에만 복원한다.

## 결과

- 장점: restic의 중복 제거/암호화/검사를 그대로 쓰고, backup 컨테이너는 대상 볼륨을 읽기만 한다. 웹에서 빈 서버 복원까지 된다(E2E `scripts/recovery-test.sh`). 아카이브 형식에 자체 암호화가 없다.
- 단점: 아카이브가 압축되지 않은 tar라 restic 저장소 크기만큼이다(pack은 이미 압축). 웹 전체 복원은 gateway가 dav/terminal-home을 쓸 수 있어야 한다. ts-state는 백업하지 않는다.
- 검증: 단위(`services/backup/src/*.test.ts`, `apps/gateway/src/backup/backup.test.ts`), 통합(`routes/backup.integration.test.ts`, 가짜 backup 서비스), E2E(`e2e/phase14.spec.ts`: S3 mock 백업/일부 복원/내보내기/웹 전체 복원, `e2e/recovery`: 빈 서버 아카이브 복원).
- 다시 검토할 조건: restic이 기본 압축 아카이브 내보내기를 지원하면, 실제 S3 공급자별 차이(B2/R2의 리전/경로 방식)가 문제가 되면, ts-state를 넣어야 할 일이 생기면.
