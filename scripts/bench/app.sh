#!/usr/bin/env bash
# app.sh <window-title> <command...>: starts a desktop app RUNS times on an X display and prints JSON with
# the median cold start (spawn to its window mapped) and the memory of its whole process tree after IDLE seconds.
set -euo pipefail
title=$1
shift
RUNS=${RUNS:-5}
IDLE=${IDLE:-10}
export DISPLAY=${DISPLAY:-:55}

if ! xdpyinfo >/dev/null 2>&1; then
  Xvfb "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp &
  trap "kill $!" EXIT
  until xdpyinfo >/dev/null 2>&1; do sleep 0.05; done
fi

tree() {
  echo "$1"
  for child in $(ps -o pid= --ppid "$1"); do tree "$child"; done
}

# sum <field>: adds a kB field of /proc/<pid>/smaps_rollup over the process tree, in MB.
sum() {
  local kb=0
  for p in $pids; do kb=$((kb + $(awk -v f="$1:" '$1 == f { print $2 }' "/proc/$p/smaps_rollup" 2>/dev/null || echo 0))); done
  echo $((kb / 1024))
}

starts=()
log=$(mktemp)
for run in $(seq "$RUNS"); do
  retried=
  start=$(date +%s%N)
  "$@" >"$log" 2>&1 &
  pid=$!
  until xwininfo -name "$title" 2>/dev/null | grep -q IsViewable; do
    kill -0 "$pid" 2>/dev/null || {
      wait "$pid" && status=0 || status=$?
      # Xvfb refuses about one connection in 40 while it keeps answering, and GTK then fails to start; start again once.
      if [ -z "$retried" ] && grep -q "Failed to initialize GTK" "$log"; then
        echo "$title could not connect to the display at run $run of $RUNS; starting it again" >&2
        retried=1
        start=$(date +%s%N)
        "$@" >"$log" 2>&1 &
        pid=$!
        continue
      fi
      echo "$title exited with status $status before its window showed, at run $run of $RUNS; its last output:" >&2
      tail -n 40 "$log" >&2
      exit 1
    }
    sleep 0.01
  done
  starts+=($((($(date +%s%N) - start) / 1000000)))
  sleep "$IDLE"
  pids=$(tree "$pid")
  rss=$(sum Rss)
  pss=$(sum Pss)
  count=$(echo "$pids" | wc -w)
  kill $pids 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  sleep 1
done

median=$(printf '%s\n' "${starts[@]}" | sort -n | sed -n "$((RUNS / 2 + 1))p")
echo "{\"cold_start_ms\": $median, \"cold_starts_ms\": [$(IFS=,; echo "${starts[*]}")], \"idle_rss_mb\": $rss, \"idle_pss_mb\": $pss, \"processes\": $count}"
