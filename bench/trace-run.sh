#!/usr/bin/env bash
# First start on a clean machine, then repeats, then with the proposed changes.
cd "$(dirname "$0")/.."
exe=node_modules/electron/dist/electron.exe
export ELECTRON_RUN_AS_NODE=1
go() { echo "== $1"; rm -f "$RUNNER_TEMP/o"; $exe -r ./bench/trace.js bench/headless.js "$(cygpath -m "$PWD")/node_modules/pinokiod" > "$RUNNER_TEMP/o" 2>&1 &
  for _ in $(seq 240); do grep -q sys_ready_total "$RUNNER_TEMP/o" 2>/dev/null && break; sleep 0.5; done
  sleep 1; taskkill //IM electron.exe //T //F > /dev/null 2>&1; wait
  if [ "$2" = full ]; then grep '^@@' "$RUNNER_TEMP/o"; else grep -E '^@@ (sys_ready_total|server_ready_total|start|require|bin.init|shell.init)' "$RUNNER_TEMP/o"; fi; }
go first full; go second full; go third
export BENCH_FAST=1
go fast-fill; go fast1 full; go fast2; go fast3
