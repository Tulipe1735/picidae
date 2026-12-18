#!/usr/bin/env bash
# Ubuntu x86-64. The host packages are listed in README.md.
set -euo pipefail
cd "$(dirname "$0")/../.."
npm ci
npm run native:build
cache=${CU_BENCH_CACHE:-"$HOME/.cache/picidae-cu"}
mkdir -p "$cache/src"
cd "$cache"
checkout() {
  local repo=$1 commit=$2 folder="src/${1##*/}"
  if ! test -d "$folder/.git"; then
    git init -q "$folder"
    git -C "$folder" fetch --depth 1 "https://github.com/$repo.git" "$commit"
    git -C "$folder" checkout -q --detach FETCH_HEAD
  fi
  test "$(git -C "$folder" rev-parse HEAD)" = "$commit"
  git -C "$folder" diff --quiet HEAD -- "$3"
  test -d "$folder/$3"
}
checkout tastejs/todomvc ff43b02e59dfa604386bb382034b2cd07c2bcd8a examples/javascript-es5/dist
checkout gabrielecirulli/2048 478b6ec346e3787f589e4af751378d06ded4cbbc js
test -x py/bin/python || python3 -m venv py
if command -v uv >/dev/null; then
  uv pip install --python py/bin/python pillow==13.0.0 python-xlib==0.33
else
  py/bin/python -m pip install pillow==13.0.0 python-xlib==0.33
fi
zip=electron-v45.8.1-linux-x64.zip
if ! test -f "$zip"; then
  curl -fLsS --retry 3 -o "$zip.part" "https://github.com/electron/electron/releases/download/v45.8.1/$zip"
  mv "$zip.part" "$zip"
fi
echo "d481723fa62485b11f9fb475f8d22b4d5646f39a500d4b4767f105c98140ed97  $zip" | sha256sum -c -
dist=node_modules/electron/dist
python3 -m zipfile -e "$zip" "$dist"
chmod +x "$dist/electron" "$dist/chrome-sandbox" "$dist/chrome_crashpad_handler"
