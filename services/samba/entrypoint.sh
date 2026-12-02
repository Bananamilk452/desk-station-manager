#!/bin/sh
# samba entrypoint (ADR 016)
# 1) PUID/PGID로 desk 사용자/그룹을 만든다 (gateway의 node 사용자와 같은 값, T2.36)
# 2) gateway가 쓴 smbpasswd 파일을 주기적으로 확인해 그 안의 SMB 계정 이름으로 유닉스 계정을 만든다
#    (smbpasswd 백엔드는 유닉스 계정이 있어야 인증한다. 파일 생성은 force user=desk라 UID는 항상 PUID).
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
AUTH="${SMB_AUTH_FILE:-/var/lib/desk-samba/smbpasswd}"

if ! getent group desk >/dev/null; then groupadd -o -g "$PGID" desk; fi
if ! id desk >/dev/null 2>&1; then useradd -o -u "$PUID" -g desk -M -d /nonexistent -s /usr/sbin/nologin desk; fi
mkdir -p "$(dirname "$AUTH")" /var/log/samba /run/samba /data/files
# 볼륨을 samba가 먼저 만들었으면 루트 폴더 소유자를 맞춘다 (하위는 건드리지 않는다)
if [ "$(stat -c %u /data/files)" != "$PUID" ]; then
  chown "$PUID:$PGID" /data/files
  chmod 0775 /data/files
fi

sync_users() {
  [ -f "$AUTH" ] || return 0
  # 형식: name:uid:LM:NT:[flags]:LCT-xxxx:
  cut -d: -f1 "$AUTH" | while read -r name; do
    case "$name" in
      ''|*[!a-z0-9_-]*) continue ;;
    esac
    if ! id "$name" >/dev/null 2>&1; then
      useradd -o -u "$PUID" -g desk -M -d /nonexistent -s /usr/sbin/nologin "$name"
      echo "desk-samba: added unix account for SMB user $name"
    fi
  done
}

sync_users
smbd --foreground --no-process-group --debug-stdout &
SMBD=$!
trap 'kill -TERM "$SMBD" 2>/dev/null; wait "$SMBD"; exit 0' TERM INT

last=""
while kill -0 "$SMBD" 2>/dev/null; do
  cur="$(stat -c %Y "$AUTH" 2>/dev/null || echo none)"
  if [ "$cur" != "$last" ]; then
    sync_users
    last="$cur"
  fi
  sleep 3
done
wait "$SMBD"
