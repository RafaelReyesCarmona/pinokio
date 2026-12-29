#!/usr/bin/env bash
# Usage: tray/test/run-e2e.sh [--tray-hidden] [--minimal]
# Close your own Pinokio first: it uses the same port.
cd "$(dirname "$0")/../.." || exit 1
log=$(mktemp)
E2E_LOG="$log" timeout 200 node node_modules/electron/cli.js $ELECTRON_FLAGS tray/test/e2e.js "$@"
code=$?
if [ "$code" -eq 124 ]; then echo "FAILED: Pinokio did not quit"; exit 1; fi
if [ "$(tail -n 1 "$log")" != "E2E PASSED" ]; then echo "FAILED"; exit 1; fi
echo "PASSED, and Pinokio quit by itself"
