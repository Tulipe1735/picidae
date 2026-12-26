#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env ]]; then set -a; source ./.env; set +a; fi
py="$HOME/.venvs/osworld-v2/bin/python"
case "$1" in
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
    --reasoning "${REASONING:-high}" --max-steps "${STEPS:-60}" --feedback "${FEEDBACK:-full}" --no-record)
  if [[ $1 == resume ]]; then
    [[ -f "$OUT/config.json" ]] || { echo "No previous experiment at $OUT"; exit 2; }
    args+=(--resume)
  fi
  [[ ${RETAIN:-1} == 0 ]] || args+=(--retain)
  [[ ${ABLATION:-1} == 0 ]] || args+=(--ablation)
  [[ -z ${LIMIT:-} ]] || args+=(--limit "$LIMIT")
  [[ -z ${PROGRAMS:-} ]] || args+=(--program-dir "$PROGRAMS")
  exec "$py" evals/osworld-v2/run_osworld_v2_30.py "${args[@]}"
  ;;
rq2)
  exec node reproduce/rsi.mjs "${DATASET:?Set DATASET}" "$OUT"
  ;;
*) exit 2;;
esac
