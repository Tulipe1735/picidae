#!/bin/bash
# 与 Linux CU 基线固定同一 Electron 版本，下载到被 Git 忽略的目录。
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
version=45.8.1
case "$(uname -sm)" in
  "Darwin arm64") arch=arm64; sha=953b6663354bfe9cc51a2a75eb272d1f661a5c508bb0dab0f00cc94325d595ac ;;
  "Darwin x86_64") arch=x64; sha=437f2d5572d70ba33109620f246045075849a2042bc2f3c487cf04adb1f5752f ;;
  *) echo "Requires macOS arm64 or x86_64" >&2; exit 1 ;;
esac
dest="$root/runs/electron-macos"
if [[ -e "$dest" ]]; then
  if [[ -x "$dest/Electron.app/Contents/MacOS/Electron" ]] &&
     [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$dest/Electron.app/Contents/Info.plist")" == "$version" ]]; then
    echo "Using existing Electron $version at $dest"
    exit 0
  fi
  echo "Existing directory has an unexpected Electron version: $dest" >&2
  exit 1
fi
mkdir -p "$root/runs"
tmp=$(mktemp -d "$root/runs/electron-install-XXXXXX")
trap 'rm -rf "$tmp"' EXIT
url="https://github.com/electron/electron/releases/download/v$version/electron-v$version-darwin-$arch.zip"
curl --fail --silent --show-error --location --retry 3 --proto '=https' --output "$tmp/electron.zip" "$url"
(cd "$tmp" && echo "$sha  electron.zip" | shasum -a 256 -c -)
ditto -x -k "$tmp/electron.zip" "$tmp/dist"
test -x "$tmp/dist/Electron.app/Contents/MacOS/Electron"
mv "$tmp/dist" "$dest"
echo "Installed Electron $version at $dest"
