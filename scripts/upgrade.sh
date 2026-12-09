#!/usr/bin/env bash
# Desk Station 업그레이드 (T14.14, ADR 055). 호스트에서 실행한다 (컨테이너에 Docker 쓰기 권한을 주지 않는다).
#
#   ./scripts/upgrade.sh <새 버전> [--skip-backup] [--no-pull] [--health-timeout 초] [--stable 초]
#
# 순서: 전체 백업 → 지금 이미지 기록 → DESK_VERSION 바꾸기 → 새 이미지 받기 → 재시작 → 헬스 체크(버전 + 안정 시간)
# 실패하면: gateway 정지 → 이전 이미지로 되돌림 → 마이그레이션 전 덤프(pre-migrate-<이전>-<새>.dump) 복원
#          → 결과 보고(system.upgrade 알림/감사 로그) → 이전 버전으로 다시 시작
#
# 환경변수: DESK_INFRA_DIR(기본 <레포>/infra), DESK_ENV_FILE(기본 <infra>/.env), DESK_COMPOSE_FILES(기본 "compose.yaml",
#          공백 구분), DESK_HEALTH_URL(기본 http://<HTTP_BIND 또는 127.0.0.1>:<HTTP_PORT>/api/health)
set -euo pipefail

usage() {
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}

NEW=""
SKIP_BACKUP=0
NO_PULL=0
HEALTH_TIMEOUT=240
STABLE=30
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-backup) SKIP_BACKUP=1 ;;
    --no-pull) NO_PULL=1 ;;
    --health-timeout) HEALTH_TIMEOUT="$2"; shift ;;
    --stable) STABLE="$2"; shift ;;
    -h|--help) usage ;;
    -*) echo "알 수 없는 옵션: $1" >&2; usage ;;
    *) NEW="${1#v}" ;;
  esac
  shift
done
[ -n "$NEW" ] || usage
if ! printf '%s' "$NEW" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
  echo "버전은 semver여야 합니다 (예: 0.15.0)" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INFRA="${DESK_INFRA_DIR:-$ROOT/infra}"
ENV_FILE="${DESK_ENV_FILE:-$INFRA/.env}"
read -r -a FILES <<< "${DESK_COMPOSE_FILES:-compose.yaml}"
COMPOSE=(docker compose --project-directory "$INFRA" --env-file "$ENV_FILE")
for f in "${FILES[@]}"; do COMPOSE+=(-f "$INFRA/$f"); done
dc() { "${COMPOSE[@]}" "$@"; }
log() { printf '\033[1m[upgrade]\033[0m %s\n' "$*"; }

[ -f "$ENV_FILE" ] || { echo "$ENV_FILE 이 없습니다 (cp infra/.env.example infra/.env)" >&2; exit 2; }

env_get() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true; }
env_set() {
  if grep -qE "^$1=" "$ENV_FILE"; then
    sed -i.bak -E "s|^$1=.*|$1=$2|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
  fi
}

PREV="$(env_get DESK_VERSION)"
[ -n "$PREV" ] || { echo "$ENV_FILE에 DESK_VERSION이 없습니다 (지금 버전을 적으세요)" >&2; exit 2; }
if [ "$PREV" = "$NEW" ]; then log "이미 $NEW 입니다"; exit 0; fi
PORT="$(env_get HTTP_PORT)"
# HTTP_BIND가 특정 주소(LAN IP)면 루프백으로는 닿지 않으므로 그 주소로 확인한다
BIND="$(env_get HTTP_BIND)"
case "$BIND" in ""|0.0.0.0|::|127.0.0.1) HEALTH_HOST=127.0.0.1 ;; *:*) HEALTH_HOST="[$BIND]" ;; *) HEALTH_HOST="$BIND" ;; esac
HEALTH_URL="${DESK_HEALTH_URL:-http://$HEALTH_HOST:${PORT:-8080}/api/health}"
if [ -z "$BIND" ]; then
  log "주의: $ENV_FILE에 HTTP_BIND가 없어 웹 패널이 127.0.0.1에만 열립니다. 프록시 없이 직접 접속한다면 HTTP_BIND=0.0.0.0을 넣으세요"
fi

STATE="$INFRA/.upgrade/$(date -u +%Y%m%dT%H%M%SZ)-$PREV-$NEW"
mkdir -p "$STATE"
cp "$ENV_FILE" "$STATE/env.before"
log "$PREV → $NEW (기록: $STATE)"

# 1. 전체 백업 (켜진 저장소 전부). 실패하면 멈춘다
if [ "$SKIP_BACKUP" = 0 ]; then
  log "전체 백업 중 (pnpm cli backup --trigger pre_upgrade)"
  if ! dc exec -T gateway node apps/gateway/src/cli/index.ts backup --trigger pre_upgrade; then
    echo "백업이 실패해 업그레이드하지 않습니다. 저장소가 없다면 --skip-backup으로 건너뛸 수 있습니다" >&2
    exit 1
  fi
fi

# 2. 지금 이미지 기록 (서비스, 이미지 이름, 이미지 ID, 다이제스트)
: > "$STATE/images.txt"
for svc in $(dc ps --services); do
  cid="$(dc ps -q "$svc" | head -n 1)"
  [ -n "$cid" ] || continue
  ref="$(docker inspect -f '{{.Config.Image}}' "$cid")"
  id="$(docker inspect -f '{{.Image}}' "$cid")"
  digest="$(docker image inspect -f '{{join .RepoDigests ","}}' "$id" 2>/dev/null || true)"
  printf '%s %s %s %s\n' "$svc" "$ref" "$id" "${digest:--}" >> "$STATE/images.txt"
done
log "이미지 $(wc -l < "$STATE/images.txt")개를 기록했습니다"

gateway_started() {
  local id
  id="$(dc ps -q gateway 2>/dev/null | head -n 1 || true)"
  [ -n "$id" ] && docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$id" 2>/dev/null || true
}

health_ok() {
  # 버전이 맞고 상태가 ok인 응답이 STABLE초 동안 이어져야 성공.
  # 재시작이 빨라 폴링 사이에 끝나도 놓치지 않게 gateway 컨테이너가 그동안 다시 시작되지 않았는지도 본다
  local want="$1" deadline=$(( $(date +%s) + HEALTH_TIMEOUT )) since=0 started="" now body
  while [ "$(date +%s)" -lt "$deadline" ]; do
    body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null || true)"
    if printf '%s' "$body" | grep -q '"status":"ok"' && printf '%s' "$body" | grep -q "\"version\":\"$want\""; then
      now="$(gateway_started)"
      if [ "$since" = 0 ] || [ "$now" != "$started" ]; then
        since="$(date +%s)"
        started="$now"
      fi
      if [ $(( $(date +%s) - since )) -ge "$STABLE" ]; then return 0; fi
    else
      since=0
    fi
    sleep 3
  done
  return 1
}

rollback() {
  local reason="$1"
  log "실패: $reason → $PREV(으)로 되돌립니다"
  dc stop gateway || true
  cp "$STATE/env.before" "$ENV_FILE"
  # 기록한 이미지 ID를 원래 이름으로 다시 붙인다 (로컬 빌드 태그가 덮였어도 되돌아간다)
  while read -r svc ref id _; do
    docker tag "$id" "$ref" 2>/dev/null || log "경고: $svc 이미지($ref)를 되돌리지 못했습니다"
  done < "$STATE/images.txt"
  local dump
  dump="$(dc run --rm --no-deps -T gateway node apps/gateway/src/cli/index.ts db-dumps 2>/dev/null \
    | tr -d '\r' | grep -E "^pre-migrate-${PREV//./\\.}-${NEW//./\\.}(-[0-9TZ]+)?\.dump$" | head -n 1 || true)"
  if [ -n "$dump" ]; then
    log "마이그레이션 전 덤프 복원: $dump"
    dc run --rm --no-deps -T gateway node apps/gateway/src/cli/index.ts db-restore "$dump"
  else
    log "마이그레이션 전 덤프가 없습니다 (새 버전이 스키마를 바꾸기 전에 멈췄다)"
  fi
  dc run --rm --no-deps -T gateway node apps/gateway/src/cli/index.ts upgrade-report \
    --status rolled_back --from "$PREV" --to "$NEW" --message "$reason" || true
  dc up -d --remove-orphans
  if health_ok "$PREV"; then
    log "$PREV(으)로 되돌렸습니다"
  else
    log "되돌린 뒤에도 헬스 체크를 통과하지 못했습니다. docker compose logs gateway 와 docs/backup.md(전체 복원)를 보세요"
  fi
  exit 1
}

# 3. 새 이미지
env_set DESK_VERSION "$NEW"
if [ "$NO_PULL" = 0 ]; then
  log "새 이미지 받는 중"
  if ! dc pull --quiet; then rollback "새 이미지를 받지 못했습니다"; fi
fi

# 4. 재시작 + 헬스 체크 (gateway는 마이그레이션이 있으면 먼저 덤프를 만든다)
log "다시 시작하는 중"
if ! dc up -d --remove-orphans; then rollback "컨테이너를 시작하지 못했습니다"; fi
if ! health_ok "$NEW"; then rollback "헬스 체크 실패 (${HEALTH_TIMEOUT}초 안에 ${STABLE}초 동안 정상이 아니었습니다)"; fi

log "$NEW(으)로 업그레이드했습니다"
