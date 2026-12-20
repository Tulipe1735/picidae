#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
demo="$PWD/demos/online-mall"
repo=$(realpath "${WEB:-../online-mall/web}")
intent=$(realpath "${INTENTS:-$demo/intent.md}")
mkdir -p runs
run=$(mktemp -d "$PWD/runs/mall-video-XXXXXX")
echo "Output: $run"
cli=(node src/cli.ts)
model=(--provider "${PROVIDER:-ollama}" --model "${MODEL:-qwen3.5:4b}")
if [[ -n "${ENDPOINT:-}" ]]; then model+=(--endpoint "$ENDPOINT"); fi
if [[ -n "${PLAN:-}" ]]; then
  plan=$(realpath "$PLAN")
else
  plan="$run/plan.json"
  node "$demo/generate.mjs" "$repo" "$intent" "${ID:-merchant.login.invalid}" "$plan" | tee "$run/design.log"
fi
cat "$plan"
(cd "$repo" && VITE_MALL_CHANNEL_KEY=pk_browser_demo bun run vite build --outDir "$run/site")
args=(run --repo "$repo" --intents "$intent" --plan "$plan" --widths 1200 --web-backend playwright --embed)
if grep -q '"meaning"' "$plan"; then args+=("${model[@]}"); fi
if [[ "${REGRESSION:-1}" == 1 ]]; then
  node "$demo/regression.mjs" "$run/site" "$run/broken"
  "${cli[@]}" "${args[@]}" --dist "$run/broken" --out "$run/fault" || test "$?" = 1
  args+=(--recheck "$run/fault/report.json")
fi
status=0
"${cli[@]}" "${args[@]}" --dist "$run/site" --out "$run/clean" || status=$?
node "$demo/video.mjs" "$run"
echo "Video: $run/demo.mp4"
exit "$status"
