#!/usr/bin/env bash
set -eo pipefail
cd "$(dirname "$0")/../.."
demo="$PWD/demos/online-mall"
repo=$(realpath "${WEB:-../online-mall/web}")
mkdir -p runs
dir=$(mktemp -d "$PWD/runs/terra-screen-XXXXXX")
echo "Output: $dir"
export PROVIDER=openai MODEL=codex/gpt-6.1-terra ENDPOINT=http://127.0.0.1:3425/v1
node "$demo/generate.mjs" "$repo" "$demo/intent.md" merchant.login.invalid "$dir/plan.json" | tee "$dir/plan.log"
(cd "$repo" && VITE_MALL_CHANNEL_KEY=pk_browser_demo bun run vite build --outDir "$dir/site")
if ! command -v Xvfb >/dev/null && [[ -f runs/cu-ldy34Z/env ]]; then
  source runs/cu-ldy34Z/env
fi
unset WAYLAND_DISPLAY
xvfb-run -a -s '-screen 0 1920x1080x24 -nolisten tcp' bash -c '
  SCREEN_ID="$DISPLAY" node demos/online-mall/live.mjs "$1" "$1/site"
' _ "$dir" | tee "$dir/screen.log"
echo "$dir/screen.mp4"
