#!/usr/bin/env bash
# 실패한 업그레이드 롤백 테스트 (T14.16, 14단계 완료 기준, ADR 055). CI와 로컬에서 같은 절차를 돈다.
#
# 1. 지금 로컬 이미지(desk-station-*:local)를 desk-e2e-*:<A>로 붙이고, gateway만 "고장 난" <B>를 만든다:
#    새 마이그레이션(upgrade_canary 테이블)을 실행한 뒤 20초 만에 죽는다
# 2. A로 설치하고 데이터(파일)를 만든다
# 3. scripts/upgrade.sh B → 헬스 체크 실패 → 롤백(이전 이미지 + 마이그레이션 전 덤프 복원)
# 4. 확인: A가 돌고, canary 테이블이 없고, 데이터가 그대로이고, system.upgrade 실패 기록이 남았다
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INFRA="$ROOT/infra"
cd "$ROOT"
A="$(node -p "require('./apps/gateway/package.json').version")"
B="${A}-broken.1"
PREFIX="desk-e2e"
WORK="$(mktemp -d)"
ENV_FILE="$WORK/upgrade.env"
TOKEN="e2e-setup-token-0123456789abcdef"
PASSWORD="rollback drill password 2026"
PORT="${HTTP_PORT:-8080}"
BASE="http://127.0.0.1:$PORT"
log() { printf '\033[1m[rollback-test]\033[0m %s\n' "$*"; }
fail() { echo "실패: $*" >&2; exit 1; }

cat > "$ENV_FILE" <<EOF
DESK_IMAGE_PREFIX=$PREFIX
DESK_VERSION=$A
DESK_SETUP_TOKEN=$TOKEN
HTTP_PORT=$PORT
SMB_PORT=${SMB_PORT:-445}
EOF
COMPOSE=(docker compose --project-directory "$INFRA" --env-file "$ENV_FILE" -f "$INFRA/compose.yaml" -f "$INFRA/compose.e2e.yaml")
dc() { "${COMPOSE[@]}" "$@"; }

log "이미지 준비: $PREFIX-*:$A, 고장 난 gateway $B"
for svc in gateway docrunner terminal radicale samba backup kdeconnect; do
  if docker image inspect "desk-station-$svc:local" > /dev/null 2>&1; then
    docker tag "desk-station-$svc:local" "$PREFIX-$svc:$A"
    docker tag "desk-station-$svc:local" "$PREFIX-$svc:$B"
  fi
done
mkdir -p "$WORK/broken"
node - > "$WORK/broken/_journal.json" <<'EOF'
const j = JSON.parse(require("fs").readFileSync("./packages/db/drizzle/meta/_journal.json", "utf8"));
const last = j.entries.at(-1);
j.entries.push({ idx: last.idx + 1, version: last.version, when: last.when + 1000, tag: "9999_upgrade_canary", breakpoints: true });
process.stdout.write(JSON.stringify(j, null, 2));
EOF
echo 'CREATE TABLE "upgrade_canary" ("id" integer);' > "$WORK/broken/9999_upgrade_canary.sql"
cat > "$WORK/broken/Dockerfile" <<EOF
FROM $PREFIX-gateway:$A
COPY _journal.json /repo/packages/db/drizzle/meta/_journal.json
COPY 9999_upgrade_canary.sql /repo/packages/db/drizzle/9999_upgrade_canary.sql
RUN sed -i 's/"version": "$A"/"version": "$B"/' /repo/apps/gateway/package.json
# 마이그레이션까지 한 뒤 20초 만에 죽는다 (헬스 체크 안정 시간보다 짧다)
CMD ["sh", "-c", "node apps/gateway/src/main.ts & sleep 20; kill \$!; exit 1"]
EOF
docker build -q -t "$PREFIX-gateway:$B" "$WORK/broken" > /dev/null

log "$A 설치"
dc down -v --remove-orphans > /dev/null 2>&1 || true
dc up -d --no-build --wait --wait-timeout 240 > /dev/null
JAR="$WORK/cookies"
api() { curl -fsS -b "$JAR" -c "$JAR" -H "origin: $BASE" -H "content-type: application/json" -X "$1" "$BASE$2" ${3:+--data "$3"}; }
api POST /api/setup/token "{\"token\":\"$TOKEN\"}" > /dev/null
api PUT /api/setup/basics '{"locale":"ko","timezone":"Asia/Seoul","publicOrigin":null}' > /dev/null
api POST /api/setup/password "{\"password\":\"$PASSWORD\"}" > /dev/null
api POST /api/setup/recovery-codes > /dev/null
api POST /api/setup/complete > /dev/null
MARK="rollback-$(date +%s)"
api POST /api/modules/files/new-file "{\"dir\":\"/\",\"name\":\"$MARK.md\",\"content\":\"$MARK\"}" > /dev/null

log "업그레이드 $A → $B (실패해야 한다)"
set +e
DESK_INFRA_DIR="$INFRA" DESK_ENV_FILE="$ENV_FILE" DESK_COMPOSE_FILES="compose.yaml compose.e2e.yaml" \
  "$ROOT/scripts/upgrade.sh" "$B" --skip-backup --no-pull --health-timeout 90 --stable 30
code=$?
set -e
[ "$code" -ne 0 ] || fail "고장 난 업그레이드가 성공으로 끝났습니다"

log "확인"
grep -q "^DESK_VERSION=$A$" "$ENV_FILE" || fail ".env가 $A로 돌아오지 않았습니다"
curl -fsS "$BASE/api/health" | grep -q "\"version\":\"$A\"" || fail "$A가 돌고 있지 않습니다"
canary="$(dc exec -T postgres psql -U desk -d desk -tAc "select to_regclass('public.upgrade_canary') is null")"
[ "$canary" = "t" ] || fail "마이그레이션 전 덤프가 복원되지 않았습니다 (upgrade_canary 테이블이 남음)"
dumps="$(dc exec -T gateway node apps/gateway/src/cli/index.ts db-dumps | tr -d '\r')"
printf '%s\n' "$dumps" | grep -q "^pre-migrate-$A-$B" || fail "마이그레이션 전 덤프가 없습니다"
api POST /api/auth/login/password "{\"password\":\"$PASSWORD\"}" > /dev/null
[ "$(api GET "/api/modules/files/raw?path=%2F$MARK.md")" = "$MARK" ] || fail "업그레이드 전 데이터가 없습니다"
for _ in $(seq 1 20); do
  rec="$(dc exec -T postgres psql -U desk -d desk -tAc "select success from audit_log where action = 'system.upgrade' order by id desc limit 1")"
  [ "$rec" = "f" ] && break
  sleep 2
done
[ "$rec" = "f" ] || fail "system.upgrade 실패 기록이 없습니다"
log "통과: $B 실패 → $A로 롤백, 덤프 복원, 데이터 유지, 기록 남음"
rm -rf "$WORK"
