#!/usr/bin/env bash
# Isolated X11 desktop for the CU benchmark: private Xvfb + Openbox + D-Bus/AT-SPI.
# Usage: bash evals/cu-benchmark/session.sh <command...>
# Keyboard traffic, accessibility snapshots and window inventory stay inside this session;
# the host WSLg display is hidden by a private /tmp/.X11-unix.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
cd "$repo"
# shellcheck disable=SC1090
if [[ -n "${CU_SYSROOT_ENV:-}" ]]; then
  source "$CU_SYSROOT_ENV"
elif [[ -f runs/cu-live-WPztx0/env ]]; then
  source runs/cu-live-WPztx0/env
fi
export CU_BENCH_CACHE="${CU_BENCH_CACHE:-$HOME/.cache/picidae-cu}"
state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
export CU_STATE="$state" CU_REAL_HOME="$HOME"
export XDG_RUNTIME_DIR="$state" GDK_BACKEND=x11 XDG_SESSION_TYPE=x11 NO_AT_BRIDGE=0
export ELECTRON_DISABLE_SECURITY_WARNINGS=1
unset AT_SPI_BUS_ADDRESS WAYLAND_DISPLAY DISPLAY
export HOME="$state"
bwrap --die-with-parent --bind / / --dev /dev --proc /proc --tmpfs /tmp/.X11-unix \
  xvfb-run -a -s "-screen 0 900x640x24" dbus-run-session -- bash -eu -c '
    openbox --sm-disable >/dev/null 2>&1 &
    wm=$!
    trap "kill $wm 2>/dev/null || true" EXIT
    sleep 0.4
    "$@"
  ' cu-session "$@"
