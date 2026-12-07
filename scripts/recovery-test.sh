#!/usr/bin/env bash
# 복구 테스트 (T14.16, 14단계 완료 기준). docs/backup.md "복구 테스트"의 자동화판이다.
# 서버 A(새 설치)에서 데이터 → S3(mock) 백업 → 단일 아카이브 내보내기 → 스택과 볼륨을 모두 지우고(빈 서버 B)
# → 설치 마법사 "백업에서 복원" → 다시 시작 → 로그인 → 데이터 확인. 이미지는 미리 빌드해 둔다 (desk-station-*:local).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export DESK_SETUP_TOKEN="${DESK_SETUP_TOKEN:-e2e-setup-token-0123456789abcdef}"
export E2E_SETUP_TOKEN="$DESK_SETUP_TOKEN"
export E2E_BASE_URL="${E2E_BASE_URL:-http://localhost:8080}"
export RECOVERY_DIR="${RECOVERY_DIR:-$ROOT/.e2e-recovery}"
COMPOSE=(docker compose -f infra/compose.yaml -f infra/compose.e2e.yaml)
log() { printf '\033[1m[recovery-test]\033[0m %s\n' "$*"; }

fresh() {
  "${COMPOSE[@]}" down -v --remove-orphans > /dev/null 2>&1 || true
  "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 240 > /dev/null
}

rm -rf "$RECOVERY_DIR"
log "서버 A: 새 설치 → 백업 → 아카이브"
fresh
RECOVERY_STEP=export pnpm exec playwright test --project=recovery
test -s "$RECOVERY_DIR/desk-backup.tar"

log "빈 서버 B (모든 볼륨 삭제)"
fresh
RECOVERY_STEP=restore pnpm exec playwright test --project=recovery
log "통과: 빈 서버에 아카이브로 복원 → 로그인 → 데이터 확인"
