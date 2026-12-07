#!/usr/bin/env sh
set -eu

REPO="northsea4/agy-search-optimizer"
BRANCH="${AGY_SEARCH_OPTIMIZER_BRANCH:-main}"

if ! command -v node >/dev/null 2>&1; then
  echo "[agy-search-optimizer] Error: Node.js (>= 22) is required." >&2
  exit 1
fi

SCRIPT_DIR=""
if [ -n "${0:-}" ] && [ -f "$0" ]; then
  SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
fi

if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/scripts/install.mjs" ] && [ -f "$SCRIPT_DIR/dist/main.mjs" ]; then
  exec node "$SCRIPT_DIR/scripts/install.mjs" "$@"
fi

if ! command -v curl >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1; then
  echo "[agy-search-optimizer] Error: curl and tar are required for remote installation." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

ARCHIVE_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
echo "[agy-search-optimizer] Downloading ${ARCHIVE_URL} ..."
curl -fsSL "$ARCHIVE_URL" | tar -xz -C "$TMP_DIR"

EXTRACTED_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [ -z "$EXTRACTED_DIR" ] || [ ! -f "$EXTRACTED_DIR/scripts/install.mjs" ]; then
  echo "[agy-search-optimizer] Error: Downloaded archive does not contain scripts/install.mjs." >&2
  exit 1
fi

node "$EXTRACTED_DIR/scripts/install.mjs" "$@"
