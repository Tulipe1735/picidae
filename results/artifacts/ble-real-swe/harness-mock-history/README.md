# Harness Mock Fix History

This directory documents the real-repo evaluation harness mock/shim fixes performed during calibration and P0 grading (see `results/ble-real-swe9-p0-helium-med.md` §4).

- `scoring-timeline.json` contains:
  1. `parentTranscriptCommandEvents`: 22 verbatim `verify-calibration.mjs` / `run-p0.mjs grade` command events extracted from the parent session transcript (lines 540–795).
  2. `multiEntryArmStateRounds`: Raw multi-entry `rounds[]` arrays from `arm-state.json` for arms that were re-graded after a harness mock fix or had multiple rounds:
     - `swe_element_ad26925b/Picidae_patch_blind` (2 entries)
     - `swe_openlib_0dc5b20f/B0_no_verifier` (2 entries)
     - `swe_openlib_0dc5b20f/Picidae_patch_blind` (2 entries)
     - `swe_openlib_53d376b1/Picidae_patch_blind` (2 entries)

**Important Note on `mcp-verify-r1/`**: When an arm was re-graded at `--round 1` after a harness mock fix (e.g., `swe_element_ad26925b/Picidae_patch_blind`, `swe_openlib_0dc5b20f/B0_no_verifier`, `swe_openlib_0dc5b20f/Picidae_patch_blind`), the script overwrote `mcp-verify-r1/` in place with the post-fix MCP verification artifacts. The pre-fix scores remain preserved inside `arm-state.json` and `scoring-timeline.json`. By contrast, `swe_openlib_53d376b1/Picidae_patch_blind` is a genuine **2-round agent repair** (NOT a mock fix): both `mcp-verify-r1/` (Round 1 `APP_BUG`) and `mcp-verify-r2/` (Round 2 `PASS`), plus `patch-round-1.diff` and `patch-round-2.diff`, are preserved separately.
