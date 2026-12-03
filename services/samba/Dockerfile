# syntax=docker/dockerfile:1
# Samba: 파일 볼륨을 SMB로 공유한다 (SPEC 7.1, TASK T2.34~T2.36, ADR 016).
# 계정은 gateway가 공유 볼륨에 쓰는 smbpasswd 파일(NT 해시)로만 만든다. 이미지에는 계정이 없다.
FROM debian:trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends samba smbclient tini \
    && rm -rf /var/lib/apt/lists/* /etc/samba/smb.conf

COPY smb.conf /etc/samba/smb.conf
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh \
    && mkdir -p /data/files /var/lib/desk-samba \
    && chown 1000:1000 /data/files

# gateway(node 사용자)와 같은 UID/GID로 파일을 만든다 (T2.36)
ENV PUID=1000 \
    PGID=1000 \
    SMB_AUTH_FILE=/var/lib/desk-samba/smbpasswd

EXPOSE 445
VOLUME ["/data/files", "/var/lib/desk-samba"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["smbcontrol", "smbd", "ping"]
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
