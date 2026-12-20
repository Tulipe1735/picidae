#!/usr/bin/env bash
# Allocate a fresh virtual display only. Never fall back to the interactive display.
set -euo pipefail
export DISPLAY=:$((200 + $$ % 5000))
if xdotool getdisplaygeometry >/dev/null 2>&1; then exit 1; fi
if [[ -n "${P0_XBIN:-}" ]]; then
  proot -b "$P0_XBIN:/usr/bin" "$P0_XBIN/Xvfb" "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp &
else
  Xvfb "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp &
fi
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
sleep 1
kill -0 "$server"
test "$(xdotool getdisplaygeometry)" = "1600 1000"
openbox >runs/p0/openbox.log 2>&1 &
wm=$!
trap 'kill "$wm" "$server" 2>/dev/null || true' EXIT
sleep 1
kill -0 "$wm"
if [[ "${1:-}" == --focus-probe ]]; then
  shift
  P0_DISPLAY="$DISPLAY" node evals/focus/probe.mjs "$@"
else
  P0_DISPLAY="$DISPLAY" node evals/p0/cross.mjs "$@"
fi
