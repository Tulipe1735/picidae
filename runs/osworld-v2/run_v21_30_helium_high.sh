#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
"$HOME/.venvs/osworld-v2/bin/python" -u ./run_osworld_v2_30.py \
  --subset ./subset19_local_v21.json \
  --out ./paired_run_v21_30_helium_high \
  --model antigravity/gemini-helium \
  --reasoning high \
  --max-steps 60 \
  --no-record \
  --resume
