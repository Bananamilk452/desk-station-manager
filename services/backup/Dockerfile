# syntax=docker/dockerfile:1
# backup 이미지 (T14.2, ADR 054). 빌드 컨텍스트는 레포 루트 (infra/compose.yaml 참고).
# restic(공식 릴리스 바이너리, SHA-256 확인) + Postgres 18 클라이언트(PGDG) + Node(내부 API). UID 1000(node)으로 돈다:
# 대상 볼륨이 모두 UID 1000 소유라 읽기 전용 마운트만으로 읽을 수 있고, 추가 capability가 필요 없다.

ARG NODE_VERSION=26
ARG RESTIC_VERSION=0.20.0

FROM node:${NODE_VERSION}-trixie-slim AS deps
# 런타임 의존성은 zod 하나(정확한 버전 고정, 하위 의존성 없음)라 워크스페이스 설치 대신 이 패키지만 설치한다
WORKDIR /opt/desk-backup/services/backup
COPY services/backup/package.json ./
RUN npm install --omit=dev --no-audit --no-fund --ignore-scripts --no-package-lock \
    && npm cache clean --force
COPY services/backup/src ./src

# restic 릴리스 바이너리 (아키텍처별 SHA-256: https://github.com/restic/restic/releases/download/v0.20.0/SHA256SUMS)
FROM debian:trixie-slim AS restic
ARG RESTIC_VERSION
ARG TARGETARCH
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl bzip2 \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) sum=0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7 ;; \
      arm64) sum=1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef ;; \
      *) echo "unsupported arch ${TARGETARCH}"; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/restic.bz2 \
      "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${TARGETARCH:-amd64}.bz2"; \
    echo "${sum}  /tmp/restic.bz2" | sha256sum -c -; \
    bunzip2 /tmp/restic.bz2; \
    install -m 0755 /tmp/restic /usr/local/bin/restic; \
    /usr/local/bin/restic version

FROM node:${NODE_VERSION}-trixie-slim AS runtime
# Postgres 18 클라이언트 (서버와 같은 메이저). openssh-client는 SFTP 저장소용, tar는 단일 아카이브용
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates postgresql-common openssh-client tar tini \
    && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=restic /usr/local/bin/restic /usr/local/bin/restic
COPY --from=deps /opt/desk-backup/services/backup /opt/desk-backup/services/backup
# CLI 복원이 이 이미지가 아는 마이그레이션 수준과 비교한다 (gateway와 같은 릴리스)
COPY packages/db/drizzle/meta/_journal.json /opt/desk-backup/migrations.json
COPY apps/gateway/package.json /opt/desk-backup/gateway-package.json
RUN mkdir -p /backup-src /staging /cache /backup-local /run/desk-backup \
    && chown node:node /staging /cache /backup-local /run/desk-backup
ENV BACKUP_SRC_ROOT=/backup-src \
    BACKUP_STAGING=/staging \
    BACKUP_LOCAL_ROOT=/backup-local \
    BACKUP_CACHE=/cache \
    BACKUP_TMP=/tmp
USER node
WORKDIR /opt/desk-backup
EXPOSE 8080
VOLUME ["/staging", "/cache"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=150s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/desk-backup/services/backup/src/main.ts"]
