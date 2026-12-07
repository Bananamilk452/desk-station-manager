# syntax=docker/dockerfile:1
# gateway 이미지. 빌드 컨텍스트는 레포 루트 (infra/compose.yaml 참고).
# 실행은 Node 네이티브 TypeScript(타입 제거)로 하므로 gateway 번들 단계가 없다 (ADR 004).

ARG NODE_VERSION=26
ARG PNPM_VERSION=12.25.1

FROM node:${NODE_VERSION}-trixie-slim AS base
ARG PNPM_VERSION
# npm_config_nodedir: 이미지에 든 Node 헤더를 쓴다 (pnpm 내장 node-gyp의 헤더 내려받기가 실패한다, node-pty)
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    npm_config_nodedir=/usr/local
RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force
# 14단계: 마이그레이션 전 DB 덤프와 롤백(pg_dump/pg_restore/psql)에 Postgres 18 클라이언트(PGDG)가 필요하다 (ADR 055)
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates postgresql-common \
    && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

# 네이티브 모듈(node-pty, argon2 등) 빌드 도구 + 의존성 미리 받기
FROM base AS fetch
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

# 개발용 (compose.dev.yaml): 전체 의존성 + 소스, 소스 변경은 compose watch로 동기화
FROM fetch AS dev
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --prefer-offline --frozen-lockfile
ENV NODE_ENV=development
EXPOSE 8080 5173
CMD ["pnpm", "--filter", "@desk/gateway", "dev"]

FROM dev AS build
RUN pnpm --filter @desk/web build

# 운영 의존성만 설치
FROM fetch AS prod-deps
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prefer-offline --frozen-lockfile --prod --filter "@desk/gateway..."

FROM base AS runtime
# 영상 썸네일용 ffmpeg (T2.9). 이미지를 줄이려면 --build-arg WITH_FFMPEG=false (영상 썸네일만 빠진다)
ARG WITH_FFMPEG=true
RUN if [ "$WITH_FFMPEG" = "true" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends ffmpeg \
      && rm -rf /var/lib/apt/lists/*; \
    fi
ENV NODE_ENV=production \
    PORT=8080 \
    CONFIG_DIR=/config \
    DATA_DIR=/data \
    CACHE_DIR=/cache
COPY --from=prod-deps --chown=node:node /repo /repo
COPY --from=build --chown=node:node /repo/apps/web/dist /repo/apps/web/dist
# node 사용자(UID 1000)가 파일 볼륨의 소유자다. samba도 같은 UID로 쓴다 (T2.36)
RUN mkdir -p /config /data/files /data/samba /data/mail /data/versions /data/dav /data/terminal-home /data/db-dumps /cache /run/desk-search /run/desk-memory /run/desk-docs /run/desk-terminal /run/desk-kdeconnect /run/desk-backup /kdeconnect-inbox /scratch /backup-staging \
    && chown -R node:node /config /data /cache /run/desk-search /run/desk-memory /run/desk-docs /run/desk-terminal /run/desk-kdeconnect /run/desk-backup /kdeconnect-inbox /scratch /backup-staging
USER node
EXPOSE 8080
VOLUME ["/config", "/data/files", "/data/samba", "/data/mail", "/data/versions", "/data/dav", "/data/terminal-home", "/data/db-dumps", "/cache", "/run/desk-search", "/run/desk-memory", "/run/desk-docs", "/run/desk-terminal", "/run/desk-kdeconnect", "/run/desk-backup", "/kdeconnect-inbox", "/scratch", "/backup-staging"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "apps/gateway/src/main.ts"]
