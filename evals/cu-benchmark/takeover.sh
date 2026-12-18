#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
export CU_TAKEOVER=1
bash evals/cu-benchmark/session.sh node evals/cu-benchmark/run.mjs "$1" '^(A3|B1|B5|C1)$' 321 clean "${2:-runs/cu-takeover}"
