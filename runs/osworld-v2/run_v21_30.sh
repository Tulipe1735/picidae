#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
"$HOME/.venvs/osworld-v2/bin/python" ./run_osworld_v2_30.py \
  --subset ./subset10_v21.json \
  --out ./paired_run_v21_30 \
  --model antigravity/gemini-helium \
  --reasoning medium \
  --max-steps 60 \
  --limit 10 \
  --no-record \
  --resume
