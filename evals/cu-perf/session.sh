#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
export HOME="$1" XDG_RUNTIME_DIR="$1" GDK_BACKEND=x11 XDG_SESSION_TYPE=x11 NO_AT_BRIDGE=0
unset AT_SPI_BUS_ADDRESS WAYLAND_DISPLAY DISPLAY XAUTHORITY XDG_CACHE_HOME XDG_CONFIG_HOME XDG_DATA_HOME
shift
exec xvfb-run -a -s '-screen 0 1280x900x24' dbus-run-session -- bash -eu -c '
  openbox --sm-disable &
  wm=$!
  trap "kill $wm 2>/dev/null || true" EXIT
  sleep 0.25
  args=()
  case "$1" in
    tier2-noise-gate) args+=(--blink) ;;
    tier2-canvas-restore|takeover-preempt) args+=(--typist-only) ;;
  esac
  /usr/bin/python3 -B ../cu/gtk_fixture.py "${args[@]}" &
  gtk=$!
  canvas=""
  if [[ "${args[*]}" = --typist-only ]]; then
    /usr/bin/python3 -B ../cu/canvas_fixture.py &
    canvas=$!
  fi
  trap "kill $wm $gtk $canvas 2>/dev/null || true; wait || true" EXIT
  node trial.mjs "$gtk" "${canvas:-$gtk}" "$@"
' rq3 "$@"
