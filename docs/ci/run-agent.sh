#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -d "$SCRIPT_DIR/node_modules/playwright" ]; then
  echo "Installing CI Playwright dependency in ci/..."
  npm --prefix "$SCRIPT_DIR" install --no-audit --no-fund
fi

if [ "${CI_SKIP_BROWSER_INSTALL:-0}" != "1" ]; then
  "$SCRIPT_DIR/node_modules/.bin/playwright" install chromium >/dev/null
fi

node "$SCRIPT_DIR/run-agent-ci.mjs" "$@"
