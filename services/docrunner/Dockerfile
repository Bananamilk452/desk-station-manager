# docrunner: Hermes microsoft-office/pdf scripts + LibreOffice in an isolated
# container (ADR 033, ADR 037). Targets:
#   runtime (default) - the service image
#   test              - runtime + pytest + tests (docker build --target test)

ARG PYTHON_IMAGE=python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64

# --- Pretendard TTF (pinned release, sha256-verified) -----------------------------
FROM ${PYTHON_IMAGE} AS fonts
ARG PRETENDARD_VERSION=1.3.9
ARG PRETENDARD_SHA256=04be351a74d6bf7d60c480a3087e51d185485d35a52023142af1df19eb8c428a
ADD --checksum=sha256:${PRETENDARD_SHA256} \
    https://github.com/orioncactus/pretendard/releases/download/v${PRETENDARD_VERSION}/Pretendard-${PRETENDARD_VERSION}.zip \
    /tmp/pretendard.zip
RUN echo "${PRETENDARD_SHA256}  /tmp/pretendard.zip" | sha256sum -c - \
 && python -c "import zipfile; z = zipfile.ZipFile('/tmp/pretendard.zip'); \
[z.extract(n, '/tmp/p') for n in z.namelist() if n.startswith('public/static/alternative/') and n.endswith('.ttf')]" \
 && mkdir -p /out \
 && cp /tmp/p/public/static/alternative/*.ttf /out/ \
 && ls /out/Pretendard-Regular.ttf /out/Pretendard-Bold.ttf

# --- base: system packages, Python deps, fonts, code --------------------------------
FROM ${PYTHON_IMAGE} AS base
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    HOME=/tmp \
    TMPDIR=/tmp

# LibreOffice headless (Writer/Calc/Impress only), poppler (pdftoppm for
# pptx_render), Noto CJK. No recommends: no Java, no GUI toolkits.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      fonts-noto-cjk poppler-utils \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives /usr/share/doc/* /usr/share/man/*

COPY --from=fonts /out/ /usr/share/fonts/truetype/pretendard/
RUN chmod 0644 /usr/share/fonts/truetype/pretendard/*.ttf && fc-cache -f

COPY requirements.txt /tmp/requirements.txt
RUN pip install --require-hashes --only-binary=:all: --no-deps -r /tmp/requirements.txt \
 && rm /tmp/requirements.txt

# Non-root runtime user (uid/gid 10001; not 1000 so it never matches a host
# login user's uid on bind mounts). /scratch and /run/desk-docrunner (token
# file volume) are created with this owner and mode 2770 so fresh named
# volumes inherit it; the gateway joins gid 10001 (compose group_add) to read
# results, delete job dirs and write the token file.
RUN groupadd --system --gid 10001 docrunner \
 && useradd --system --uid 10001 --gid 10001 --home-dir /tmp --no-create-home \
      --shell /usr/sbin/nologin docrunner \
 && mkdir -p /data/files /scratch /run/desk-docrunner /opt/docrunner/bin \
 && chown 10001:10001 /scratch /run/desk-docrunner \
 && chmod 2770 /scratch /run/desk-docrunner

WORKDIR /app
COPY vendor/ /app/vendor/
COPY runner/ /app/runner/
COPY tools.json /app/tools.json
RUN install -m 0755 /app/runner/soffice_wrapper.py /opt/docrunner/bin/soffice \
 && python -m compileall -q /app/runner /app/vendor \
 && chmod -R a+rX,go-w /app

ENV FILES_ROOT=/data/files \
    SCRATCH_ROOT=/scratch \
    DOCRUNNER_PORT=8080 \
    PATH=/opt/docrunner/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# --- test: runtime + pytest + tests --------------------------------------------------
FROM base AS test
COPY requirements-dev.txt /tmp/requirements-dev.txt
RUN pip install --require-hashes --only-binary=:all: --no-deps -r /tmp/requirements-dev.txt \
 && rm /tmp/requirements-dev.txt
COPY tests/ /app/tests/
COPY pytest.ini /app/pytest.ini
USER 10001:10001
CMD ["python", "-m", "pytest"]

# --- runtime (default target) -----------------------------------------------------------
FROM base AS runtime
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=4).status == 200 else 1)"]
CMD ["python", "-m", "runner.server"]
