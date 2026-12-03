# Radicale CalDAV/CardDAV 서버 (T3.10, ADR 020). internal 네트워크 전용이고 gateway만 접속한다.
# 인증은 gateway가 하고 X-Remote-User 헤더로 사용자를 넘긴다 (auth type = http_x_remote_user).
FROM python:3.13-alpine

ARG RADICALE_VERSION=3.9.2
ARG PUID=1000
ARG PGID=1000

RUN pip install --no-cache-dir "radicale==${RADICALE_VERSION}" \
  && addgroup -g "${PGID}" radicale \
  && adduser -D -H -u "${PUID}" -G radicale radicale \
  && mkdir -p /data/collections \
  && chown -R radicale:radicale /data

COPY config /etc/radicale/config

USER radicale
VOLUME ["/data"]
EXPOSE 5232

HEALTHCHECK --interval=10s --timeout=3s --retries=10 \
  CMD python -c "import socket; socket.create_connection(('127.0.0.1', 5232), 2)" || exit 1

CMD ["radicale", "--config", "/etc/radicale/config"]
