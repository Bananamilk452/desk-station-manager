#!/bin/sh
# Re-vendor Hermes Agent's microsoft-office and pdf skills at a given commit.
#
# Usage (from anywhere):  sh services/docrunner/scripts/update-vendor.sh <40-hex commit sha>
#
# 1. downloads https://github.com/NousResearch/hermes-agent/archive/<sha>.tar.gz
# 2. replaces vendor/hermes/{microsoft-office,pdf}/ with LICENSE, SKILL.md,
#    scripts/, references/, tests/ from skills/productivity/<skill>/
# 3. deletes the OCR files (AGPL-3.0 PyMuPDF / GPL-3.0 marker) - never vendored
# 4. re-applies vendor/local-modifications.patch (fails loudly if it no longer applies)
# 5. updates HERMES_COMMIT in runner/__init__.py
# Afterwards: update vendor/hermes/UPSTREAM.md, regenerate tools.json if any
# CLI changed, rebuild the image and run the test suite; review the diff in the PR.
#
# Needs: curl, tar, git (only for `git apply`, works outside a repository).
set -eu

COMMIT=${1:-}
case "$COMMIT" in
  *[!0-9a-f]* | "") echo "usage: $0 <40-hex commit sha>" >&2; exit 2 ;;
esac
if [ "${#COMMIT}" -ne 40 ]; then
  echo "commit must be a full 40-character sha" >&2
  exit 2
fi

HERE=$(cd "$(dirname "$0")/.." && pwd)
VENDOR="$HERE/vendor/hermes"
PATCH="$HERE/vendor/local-modifications.patch"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

echo "downloading hermes-agent@$COMMIT"
curl -fsSL --retry 3 --retry-delay 5 \
  "https://github.com/NousResearch/hermes-agent/archive/$COMMIT.tar.gz" -o "$TMP/src.tar.gz"
tar -xzf "$TMP/src.tar.gz" -C "$TMP" "hermes-agent-$COMMIT/skills/productivity/microsoft-office" \
  "hermes-agent-$COMMIT/skills/productivity/pdf"
SRC="$TMP/hermes-agent-$COMMIT/skills/productivity"

for skill in microsoft-office pdf; do
  if [ ! -f "$SRC/$skill/LICENSE" ]; then
    echo "missing $skill/LICENSE upstream - stop and review the licence" >&2
    exit 1
  fi
  rm -rf "${VENDOR:?}/$skill"
  mkdir -p "$VENDOR/$skill"
  for item in LICENSE SKILL.md scripts references tests; do
    if [ -e "$SRC/$skill/$item" ]; then
      cp -R "$SRC/$skill/$item" "$VENDOR/$skill/"
    fi
  done
done

# Excluded: OCR helpers and their reference (AGPL-3.0 / GPL-3.0 dependencies).
rm -f "$VENDOR"/pdf/scripts/extract_pymupdf*.py "$VENDOR"/pdf/scripts/extract_marker*.py \
      "$VENDOR"/pdf/references/ocr-extraction.md
find "$VENDOR" -name __pycache__ -type d -prune -exec rm -rf {} +

echo "applying local modifications"
(cd "$VENDOR" && git apply --verbose "$PATCH")

sed -i.bak "s/^HERMES_COMMIT = \".*\"/HERMES_COMMIT = \"$COMMIT\"/" "$HERE/runner/__init__.py"
rm -f "$HERE/runner/__init__.py.bak"

echo "done. Next: update vendor/hermes/UPSTREAM.md (commit, date, file list),"
echo "      python -m runner.dump_tools > tools.json (if CLIs changed), rebuild and run tests."
