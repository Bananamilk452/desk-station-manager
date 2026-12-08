# syntax=docker/dockerfile:1
# kdeconnect 이미지 (T8.3, ADR 040). 빌드 컨텍스트는 레포 루트 (infra/compose.yaml 참고).
# kdeconnectd(Debian trixie 패키지, 버전 고정)를 dbus-run-session 안에서 헤드리스로 띄우고, D-Bus ↔ HTTP/WS 브리지(:7690)를 둔다.
# 클립보드 플러그인이 시스템 클립보드를 보므로 가상 X(Xvfb)와 xclip을 함께 넣는다. root 권한은 없다.

ARG NODE_VERSION=26
ARG PNPM_VERSION=12.25.1
ARG KDECONNECT_VERSION=25.04.2-1+deb13u1

FROM node:${NODE_VERSION}-trixie-slim AS deps
ARG PNPM_VERSION
# pnpm fetch가 워크스페이스의 네이티브 모듈(node-pty)도 빌드한다 (terminal Dockerfile과 같은 이유)
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    npm_config_nodedir=/usr/local
RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prefer-offline --frozen-lockfile --prod --filter "@desk/kdeconnect..."

FROM node:${NODE_VERSION}-trixie-slim AS runtime
ARG KDECONNECT_VERSION
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       kdeconnect=${KDECONNECT_VERSION} dbus dbus-x11 xvfb xclip tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# 플러그인 허용 목록 (ADR 040, 041): 배터리/클립보드/연락처/알림/핑/공유/문자만 남긴다.
# 원격 명령(runcommand), 원격 입력(mousepad), sftp, 화면 잠금 등은 지워서 폰이 요청해도 동작할 코드가 없게 한다.
# 아키텍처별 multiarch 경로 (x86_64-linux-gnu, aarch64-linux-gnu)
RUN set -eu; dir="/usr/lib/$(uname -m)-linux-gnu/qt6/plugins/kdeconnect"; test -d "$dir"; \
    for f in "$dir"/kdeconnect_*.so; do \
      case "$(basename "$f" .so)" in \
        kdeconnect_battery|kdeconnect_clipboard|kdeconnect_contacts|kdeconnect_notifications|kdeconnect_ping|kdeconnect_share|kdeconnect_sms) ;; \
        *) rm -f "$f" ;; \
      esac; \
    done; \
    rm -rf "$dir/kcms"; ls "$dir"
# node 이미지의 UID 1000 사용자를 desk로 바꾼다 (gateway와 같은 UID라 inbox 볼륨을 함께 쓴다)
RUN groupmod -n desk node \
    && usermod -l desk -d /home/desk -m -s /bin/bash node \
    && mkdir -p /run/desk-kdeconnect /opt/desk-kdeconnect /data/inbox /data/files \
    && chown desk:desk /run/desk-kdeconnect /data/inbox
ENV HOME=/home/desk \
    LANG=C.UTF-8 \
    BRIDGE_PORT=7690
COPY --from=deps /repo/node_modules /opt/desk-kdeconnect/node_modules
COPY --from=deps /repo/packages/shared /opt/desk-kdeconnect/packages/shared
COPY --from=deps /repo/services/kdeconnect /opt/desk-kdeconnect/services/kdeconnect
USER desk
WORKDIR /home/desk
# 페어링 정보/인증서(~/.config/kdeconnect)와 연락처 캐시(~/.local/share/kpeoplevcard)가 여기에 남는다
VOLUME ["/home/desk", "/data/inbox"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=150s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:7690/health').then(r=>r.json()).then(j=>process.exit(j.daemon?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["dbus-run-session", "--", "node", "/opt/desk-kdeconnect/services/kdeconnect/src/main.ts"]
