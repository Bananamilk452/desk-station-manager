#!/bin/sh
# Regenerate requirements.txt / requirements-dev.txt (exact pins + hashes)
# inside the same Python base image the docrunner Dockerfile uses.
#
# Usage (from services/docrunner):  sh scripts/compile-requirements.sh
set -eu

BASE_IMAGE="python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64"
HERE=$(cd "$(dirname "$0")/.." && pwd)

docker run --rm -v "$HERE:/work" -w /work "$BASE_IMAGE" sh -eu -c '
  pip install --quiet --disable-pip-version-check pip-tools==7.7.0
  pip-compile --quiet --strip-extras --generate-hashes --allow-unsafe \
    --no-emit-index-url --output-file requirements.txt requirements.in
  pip-compile --quiet --strip-extras --generate-hashes --allow-unsafe \
    --no-emit-index-url --output-file requirements-dev.txt requirements-dev.in
'
