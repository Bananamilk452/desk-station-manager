# Caddy + DNS provider 모듈 (내부망 HTTPS를 DNS-01 챌린지로 받을 때만 필요, ADR 011).
# 공개 도메인(80/443 포트가 인터넷에서 열려 있음)이면 공식 caddy 이미지만으로 충분하다.
# 사용: docker build -t desk-caddy-dns --build-arg CADDY_DNS_PROVIDER=cloudflare infra/caddy
#       infra/.env 에 CADDY_IMAGE=desk-caddy-dns
ARG CADDY_VERSION=2.11
ARG CADDY_DNS_PROVIDER=cloudflare

FROM caddy:${CADDY_VERSION}-builder AS builder
ARG CADDY_DNS_PROVIDER
RUN xcaddy build --with github.com/caddy-dns/${CADDY_DNS_PROVIDER}

FROM caddy:${CADDY_VERSION}
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
