# syntax=docker/dockerfile:1
# terminal 이미지 (T7.1, ADR 038). 빌드 컨텍스트는 레포 루트 (infra/compose.yaml 참고).
# 사용자의 작업 환경이다: git/node/python/일반 CLI 도구를 두고, 홈(/home/desk)은 terminal-home 볼륨에 영속화한다.
# 같은 컨테이너에서 node-pty WS 서버(:7681)와 MCP stdio 브리지가 돈다. root 권한/sudo는 없다.

ARG NODE_VERSION=26
ARG PNPM_VERSION=12.25.1

FROM node:${NODE_VERSION}-trixie-slim AS deps
ARG PNPM_VERSION
# npm_config_nodedir: 이미지에 든 Node 헤더를 쓴다 (pnpm 내장 node-gyp의 헤더 내려받기가 실패한다)
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    npm_config_nodedir=/usr/local
RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force
# node-pty는 Linux 프리빌드가 없어 node-gyp로 빌드한다
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prefer-offline --frozen-lockfile --prod --filter "@desk/terminal..."

FROM node:${NODE_VERSION}-trixie-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       bash bash-completion ca-certificates curl wget git openssh-client gnupg less nano vim-tiny \
       procps psmisc htop jq ripgrep fd-find tree unzip zip xz-utils file \
       python3 python3-venv python3-pip tini tzdata \
    && rm -rf /var/lib/apt/lists/*
# node 이미지의 UID 1000 사용자를 desk로 바꾼다 (gateway/samba와 같은 UID라 파일 볼륨을 함께 쓸 수 있다, T2.36)
RUN groupmod -n desk node \
    && usermod -l desk -d /home/desk -m -s /bin/bash node \
    && mkdir -p /run/desk-terminal /opt/desk-terminal \
    && chown desk:desk /run/desk-terminal
# npm -g, pip --user 설치가 홈(볼륨) 아래로 가게 한다 (루트 파일시스템은 읽기 전용으로 띄운다, ADR 059).
# 사용자 패키지 매니저(mise, pixi, cargo, go)의 기본 설치 위치도 홈 아래이므로 PATH에 미리 넣어 재시작 뒤에도,
# .bashrc를 읽지 않는 terminal_run/스킬 스크립트/stdio MCP에서도 보이게 한다. 캐시는 백업에서 빠지는 ~/.cache로 모은다.
ENV HOME=/home/desk \
    TERMINAL_HOME=/home/desk \
    NPM_CONFIG_PREFIX=/home/desk/.local \
    NPM_CONFIG_CACHE=/home/desk/.cache/npm \
    PIP_USER=1 \
    PATH=/home/desk/.local/bin:/home/desk/.local/share/mise/shims:/home/desk/.pixi/bin:/home/desk/.cargo/bin:/home/desk/go/bin:$PATH \
    LANG=C.UTF-8 \
    EDITOR=nano
COPY --from=deps /repo/node_modules /opt/desk-terminal/node_modules
COPY --from=deps /repo/services/terminal /opt/desk-terminal/services/terminal
USER desk
WORKDIR /home/desk
EXPOSE 7681
VOLUME ["/home/desk"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=150s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:7681/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# tini가 셸/MCP 자식 프로세스의 좀비를 거둔다
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/desk-terminal/services/terminal/src/main.ts"]
