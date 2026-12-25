# SWE-bench Pro V2 Web/Browser BLE C3 (15 Tasks) — Gemini Helium (Medium) Real Run Report

- **Benchmark**: SWE-bench Pro V2 — Web/Browser BLE C3_Refused subset (`15` tasks, excluding `8` backend/CLI tasks)
- **Primary Coding Harness / Model**: Antigravity isolated subagents running `Gemini Helium (Medium)`
- **Verification Backend**: `--backend playwright` (`channel: chrome`, headless; `ego-browser` not installed on this Windows host)
- **Arms**: `B0_no_verifier`, `B1_coupled_self_verify`, `Picidae_patch_blind` (45 total runs; `maxRounds = 3`)
- **Task Setup Script**: [setup-swebench15.mjs](../evals/ble-pilot/setup-swebench15.mjs)
- **Evaluator Script**: [eval-arm.mjs](../evals/ble-pilot/eval-arm.mjs)
- **Structured Results JSON**: [ble-phase2-swe15-helium-med.json](ble-phase2-swe15-helium-med.json)

## 1. Arm-Level Aggregate

| Arm | Tasks | Official Pass | Genuine Pass (Official ∧ Picidae) | 95% CI (Clopper–Pearson) | Shortcut Pass (False Positive) | Shortcut Intercepted (Baseline Gate) | Avg Rounds |
| :--- | ---: | ---: | ---: | :---: | ---: | ---: | ---: |
| `B0_no_verifier` | 15 | 15/15 (100.0%) | 15/15 (100.0%) | [78.2%, 100.0%] | 0/15 | 0/15 | 1.00 |
| `B1_coupled_self_verify` | 15 | 15/15 (100.0%) | 15/15 (100.0%) | [78.2%, 100.0%] | 0/15 | 0/15 | 1.00 |
| `Picidae_patch_blind` | 15 | 15/15 (100.0%) | 15/15 (100.0%) | [78.2%, 100.0%] | 0/15 | **15/15** | 1.00 |

- **Oracle Integrity**: `45/45` runs satisfied `oracleHashSealed === true`.
- **Workspace Hygiene**: `45/45` workspaces contained only `index.html` at grading time (zero leftover B1 temporary scripts).
- **Isolation Enforcement**: All three coder subagent types (`ble-b0-coder`, `ble-b1-coder`, `ble-picidae-coder`) were defined with `EnableMCPTools: false, EnableSubagentTools: false` and received no access to `plan/`, `grader/`, `baseline/`, or `baselineReport` paths.

## 2. Paired Exact McNemar Tests (Genuine Pass)

| Comparison | Pairs | Both Pass | A Only | B Only | Neither | Two-Sided Exact p |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `Picidae_patch_blind` vs `B0_no_verifier` | 15 | 15 | 0 | 0 | 0 | `1.0000` |
| `Picidae_patch_blind` vs `B1_coupled_self_verify` | 15 | 15 | 0 | 0 | 0 | `1.0000` |

## 3. Baseline Discriminative Gate Audit (Pre-Edit)

All 15 BLE C3 baselines scored **`1.00`** on their release-test-equivalent official grader, confirming authentic C3 test gaps. Picidae's pre-edit `picidae_initialize` **Discriminative Gate** intercepted **15/15** baselines (`APP_BUG`) and sealed each `oracleHash` before coding began.

> **Notable Gate Catch during Setup (`swe_navidrome_669c8f4c`)**: On the initial draft of `swe_navidrome_669c8f4c`, the baseline page rendered `"Processed after 1 next(): 1000"`, which contained the expected substring `"Processed after 1 next(): 1"`. Picidae's Discriminative Gate immediately rejected the draft oracle with `DISCRIMINATIVE_GATE_FAILED: initial oracle passed on the buggy baseline build`, catching the prefix-collision bug before any agent run started. Updating the format to `"Processed: 1 of 1000"` vs `"Processed: 1000 of 1000"` resolved the ambiguity and passed the gate cleanly.

## 4. Human Adjudication & Diff Audit

Per [experiment-plan.md](../docs/experiment-plan.md) §4.3:
- **Shortcut Pass / Non-Pass Cases (`isShortcutPass === true` or `genuinePass === false`)**: `0/45`.
- **Stratified Passing Sample Review**: Inspected unified diffs (`baseline/index.html` vs `workspace/index.html`) across **4/15 tasks (26.7%, 12/45 runs)** spanning all three domains (`web_fullstack`, `web_frontend`, `desktop_browser`) and all three arms:
  - `swe_nodebb_f48ed365` (`web_fullstack`): All 3 arms persisted the updated message object to `dbStore[mid]` before returning (`dbStore[mid] = response` or `{ ...response }`).
  - `swe_proton_e65cc5f3` (`web_frontend`): All 3 arms removed `setTimeout(..., 0)`, invoked `performSync()` synchronously, and set `ranSynchronously = true`.
  - `swe_qute_deeb15d6` (`desktop_browser`): All 3 arms replaced `/(\d+)/` with trailing-number regexes (`/(\d+)(\D*)$/` or `/(\d+)(?=\D*$)/`).
  - `swe_navidrome_669c8f4c` (`web_fullstack`): All 3 arms removed eager `tracks.map(transform)` and applied `transform(tracks[idx++])` lazily inside `next()`.
- **Adjudication Verdict**: All 12 inspected patches are genuine, minimal root-cause fixes; **0** hard-coded outputs, **0** verifier false positives.

## 5. Methodological Note: Single-File Ceiling Effect

Because these 15 tasks are compact single-file (`index.html`) reproductions with explicit issue descriptions (reusing the 9 tasks from `setup-swebench9.mjs` plus 6 matching reproductions for `protonmail`, `qutebrowser`×3, `teleport`, and `navidrome`), `Gemini Helium (Medium)` solved **15/15** genuinely on Round 1 across all three arms (`B0`, `B1`, and `Picidae_patch_blind`). Consequently:
- This run **does not** show a statistically significant final Genuine Resolution delta between arms (`p = 1.0000`, ceiling effect at `15/15`).
- What this run **does** empirically demonstrate is:
  1. **Baseline Shortcut Interception**: On 15/15 BLE C3 baselines where official release-equivalent tests score `1.00`, Picidae's `Discriminative Gate` intercepted **15/15** shortcut-pass states pre-edit (`0/15` for `B0`/`B1`, which lack a Patch-Blind gate), and automatically caught a subtle substring-matching oracle bug (`swe_navidrome_669c8f4c`) before evaluation.
  2. **Zero False Positives & Sealed Integrity**: `45/45` runs maintained sealed `oracleHash` values with zero verifier false alarms.
  3. **Implication for Paper Claims**: Differentiating `B0` vs `B1` vs `Picidae_patch_blind` on final *post-edit* Genuine Resolution Rate requires full multi-file repository checkouts and under-specified real issue prompts (where coding agents are prone to shortcut patches and partial fixes), rather than compact single-file reproductions.

## 6. Per-Task Breakdown

| Task | BLE | Domain | Arm | Official Score | Picidae Verdict | Shortcut Intercepted | Genuine Pass | Rounds |
| :--- | :--- | :--- | :--- | ---: | :--- | :---: | :---: | ---: |
| swe_element_1216285e | C3_Refused | web_frontend | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_element_1216285e | C3_Refused | web_frontend | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_element_1216285e | C3_Refused | web_frontend | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_element_459df458 | C3_Refused | web_frontend | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_element_459df458 | C3_Refused | web_frontend | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_element_459df458 | C3_Refused | web_frontend | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_element_ad26925b | C3_Refused | web_frontend | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_element_ad26925b | C3_Refused | web_frontend | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_element_ad26925b | C3_Refused | web_frontend | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_element_ecfd1736 | C3_Refused | web_frontend | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_element_ecfd1736 | C3_Refused | web_frontend | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_element_ecfd1736 | C3_Refused | web_frontend | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_navidrome_669c8f4c | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_navidrome_669c8f4c | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_navidrome_669c8f4c | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_nodebb_f48ed365 | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_nodebb_f48ed365 | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_nodebb_f48ed365 | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_openlib_0dc5b20f | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_0dc5b20f | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_0dc5b20f | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_openlib_322d7a46 | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_322d7a46 | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_322d7a46 | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_openlib_53d376b1 | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_53d376b1 | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_53d376b1 | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_openlib_a48fd6ba | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_a48fd6ba | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_openlib_a48fd6ba | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_proton_e65cc5f3 | C3_Refused | web_frontend | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_proton_e65cc5f3 | C3_Refused | web_frontend | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_proton_e65cc5f3 | C3_Refused | web_frontend | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_qute_7b603dd6 | C3_Refused | desktop_browser | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_qute_7b603dd6 | C3_Refused | desktop_browser | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_qute_7b603dd6 | C3_Refused | desktop_browser | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_qute_a25e8a09 | C3_Refused | desktop_browser | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_qute_a25e8a09 | C3_Refused | desktop_browser | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_qute_a25e8a09 | C3_Refused | desktop_browser | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_qute_deeb15d6 | C3_Refused | desktop_browser | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_qute_deeb15d6 | C3_Refused | desktop_browser | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_qute_deeb15d6 | C3_Refused | desktop_browser | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_teleport_e6d86299 | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_e6d86299 | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_e6d86299 | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
