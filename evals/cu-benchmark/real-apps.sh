#!/usr/bin/env bash
# Ubuntu 24.04 amd64. Run from the repository root after CU setup.
set -euo pipefail
root=$PWD/runs/real
if [[ ${1:-} == setup ]]; then
  mkdir -p "$root" runs/debs
  (
    cd runs/debs
    apt-get download galculator=2.1.4-1.2build2 mousepad=0.6.1-1build2 libmousepad0=0.6.1-1build2 \
      mate-calc=1.26.0-1build2 mate-calc-common=1.26.0-1build2 libgtksourceview-4-0 \
      libgtksourceview-4-common libxfce4ui-2-0 libxfce4util7 libxfconf-0-3
    for file in *.deb; do dpkg-deb -x "$file" "$root"; done
  )
  glib-compile-schemas "$root/usr/share/glib-2.0/schemas"
  exit
fi

if [[ ${1:-} != --inside ]]; then
  exec bash evals/cu-benchmark/session.sh bash "$0" --inside "$@"
fi
shift
export PATH="$root/usr/bin:$PATH" LD_LIBRARY_PATH="$root/usr/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}"
export XDG_DATA_DIRS="$root/usr/share:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
# galculator has an absolute path to its packaged GTK UI. Mount it only
# inside this session, leaving the host filesystem and the .deb unmodified.
args=()
for path in /usr/share/*; do
  if [[ $path != /usr/share/galculator ]]; then args+=(--ro-bind "$path" "$path"); fi
done
exec bwrap --bind / / --dev /dev --proc /proc --tmpfs /usr/share "${args[@]}" \
  --ro-bind "$root/usr/share/galculator" /usr/share/galculator \
  node evals/cu-benchmark/real-apps.mjs "$@"
