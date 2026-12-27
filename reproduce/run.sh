#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env && ${PICIDAE_ENV_LOADED:-0} != 1 ]]; then set -a; source ./.env; set +a; export PICIDAE_ENV_LOADED=1; fi
py="$HOME/.venvs/osworld-v2/bin/python"
export STUDY_OUT="${STUDY_OUT:-runs/study}"
export STUDY_SUBSET="${STUDY_SUBSET:-reproduce/flawed.json}"
case "$1" in
collect)
  exec "$py" reproduce/study.py online
  ;;
inventory|pack-traces|extract-traces|analyze-traces|analyze)
  exec "${ANALYSIS_PYTHON:-$py}" reproduce/analyze.py "$1"
  ;;
fetch-ble)
  exec "$py" reproduce/ble.py --fetch
  ;;
study-replay|study-regrade)
  args=()
  if [[ "$1" == study-regrade ]]; then args+=(--modal); fi
  exec "$py" reproduce/regrade.py "${args[@]}"
  ;;
plan|study-check|study-online)
  exec "$py" reproduce/study.py "${1#study-}"
  ;;
study-ble)
  export SUBSET="$STUDY_SUBSET" OUT="$STUDY_OUT/ble"
  exec "$py" reproduce/ble.py
  ;;
study-swe)
  export OUT="$STUDY_OUT/swe"
  exec "$py" reproduce/swe.py
  ;;
study-rsi)
  exec "$py" reproduce/cohorts.py
  ;;
study-report)
  exec "${ANALYSIS_PYTHON:-$py}" reproduce/summary.py
  ;;
smoke)
  unset AGENT_API_KEY
  for name in active_smoke session_smoke smoke; do
    "$py" "evals/osworld-v2/$name.py"
  done
  ;;
restore)
  exec "$py" evals/osworld-v2/restore.py "${ATTEMPT:?Set ATTEMPT}"
  ;;
doctor)
  [[ -x "$py" ]] || { echo "Missing $py. Run make setup"; exit 1; }
  exec "$py" reproduce/doctor.py
  ;;
rq1|resume)
  : "${PICIDAE_MODEL:?Set PICIDAE_MODEL in .env}" "${PICIDAE_ENDPOINT:?Set PICIDAE_ENDPOINT in .env}"
  args=(--subset "$SUBSET" --out "$OUT" --model "$PICIDAE_MODEL" --endpoint "$PICIDAE_ENDPOINT"
    --verifier-model "${PICIDAE_VERIFIER_MODEL:-$PICIDAE_MODEL}" --audit-model "${PICIDAE_AUDIT_MODEL:-${PICIDAE_VERIFIER_MODEL:-$PICIDAE_MODEL}}"
    --reasoning "${REASONING:-high}" --max-steps "${STEPS:-60}" --feedback "${FEEDBACK:-full}" --no-record
    --harness "${HARNESS:-api}")
  if [[ $1 == resume ]]; then
    [[ -f "$OUT/config.json" ]] || { echo "No previous experiment at $OUT"; exit 2; }
    args+=(--resume)
  fi
  [[ ${RETAIN:-1} == 0 ]] || args+=(--retain)
  [[ ${ABLATION:-1} == 0 ]] || args+=(--ablation)
  [[ ${DEFER:-0} == 0 ]] || args+=(--defer)
  [[ -z ${LIMIT:-} ]] || args+=(--limit "$LIMIT")
  [[ -z ${PROGRAMS:-} ]] || args+=(--program-dir "$PROGRAMS")
  exec "$py" evals/osworld-v2/run_osworld_v2_30.py "${args[@]}"
  ;;
rq2)
  exec node reproduce/rsi.mjs "${DATASET:?Set DATASET}" "$OUT"
  ;;
*) exit 2;;
esac
