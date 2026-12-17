#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
export HOME="$state" XDG_RUNTIME_DIR="$state" GDK_BACKEND=x11 XDG_SESSION_TYPE=x11 NO_AT_BRIDGE=0
unset AT_SPI_BUS_ADDRESS WAYLAND_DISPLAY DISPLAY
export FIXTURE_ARGS=""
for arg in "$@"; do
  case "${arg#--scenario=}" in
    noise) FIXTURE_ARGS="--blink" ;;
    canvas-*) FIXTURE_ARGS="--typist-only" ;;
  esac
done
# Keep keyboard traffic, accessibility snapshots and window inventory inside this test.
rc=0
xvfb-run -a dbus-run-session -- bash -eu -c '
  openbox --sm-disable >&2 &
  wm=$!
  sleep 0.4
  /usr/bin/python3 -B gtk_fixture.py $FIXTURE_ARGS >&2 &
  app=$!
  canvas=""
  if [ "$FIXTURE_ARGS" = "--typist-only" ]; then
    /usr/bin/python3 -B canvas_fixture.py >&2 &
    canvas=$!
  fi
  trap "kill $app $canvas $wm 2>/dev/null || true" EXIT
  node native.mjs "$app" "${canvas:-$app}" "$@"
' native "$@" >&2 || rc=$?
if [ -f "$state/result.json" ]; then cat "$state/result.json"; fi
exit "$rc"
