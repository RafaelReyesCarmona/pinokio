#!/usr/bin/env bash
# First start on a clean machine, then repeats, then with the proposed changes.
cd "$(dirname "$0")/.."
[ -f node_modules/electron/dist/electron.exe ] || node node_modules/electron/install.js
exe=node_modules/electron/dist/electron.exe
ls -l $exe || exit 1
export ELECTRON_RUN_AS_NODE=1
o="$RUNNER_TEMP/o"
go() { echo "== $1"; rm -f "$o"; $exe -r ./bench/trace.js bench/headless.js "$(cygpath -m "$PWD")/node_modules/pinokiod" > "$o" 2>&1 < /dev/null &
  local pid=$!
  for _ in $(seq 180); do grep -q sys_ready_total "$o" 2>/dev/null && break; kill -0 $pid 2>/dev/null || break; sleep 0.5; done
  sleep 1; taskkill //IM electron.exe //T //F > /dev/null 2>&1; sleep 1
  grep -q sys_ready_total "$o" || { echo "NOT READY"; grep -v '^@@' "$o" | tail -15; }
  if [ "$2" = full ]; then grep '^@@' "$o"; else grep -E '^@@ (sys_ready_total|server_ready_total|start|require|bin.init|shell.init)' "$o"; fi; }
# The whole program with its window, from the sources.
app() { echo "== $1"
  local t0=$(date +%s%3N) port= sys= s
  env -u ELECTRON_RUN_AS_NODE $exe -r ./bench/trace.js . > "$o" 2>&1 < /dev/null &
  while [ $(($(date +%s%3N) - t0)) -lt 90000 ]; do
    s=$(curl -s -m 5 http://localhost:42000/pinokio/startup_status)
    [ -n "$s" ] && [ -z "$port" ] && port=$(($(date +%s%3N) - t0))
    case "$s" in *'"sys_ready":true'*) sys=$(($(date +%s%3N) - t0)); break;; esac
  done
  echo "@@ APP port=$port sys_ready=$sys"; sleep 1; taskkill //IM electron.exe //T //F > /dev/null 2>&1; sleep 1; }
if [ "$1" = tools ]; then
  timeout 900 $exe bench/headless.js "$(cygpath -m "$PWD")/node_modules/pinokiod" install > "$RUNNER_TEMP/i" 2>&1 < /dev/null; tail -3 "$RUNNER_TEMP/i"; ls "$PINOKIO_HOME/bin"
  go warm; go normal full; for i in 1 2 3; do app app-normal; done
fi
export BENCH_FAST=1
go fast-first full; go fast1 full; go fast2; go fast3
for i in 1 2 3; do app app-fast; done
exit 0
