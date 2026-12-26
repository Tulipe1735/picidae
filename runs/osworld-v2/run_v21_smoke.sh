#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
exec "$HOME/.venvs/osworld-v2/bin/python" evals/osworld-v2/smoke.py
