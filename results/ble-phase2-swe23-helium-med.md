# SWE-bench Pro V2 BLE C3 Full Suite (23 Tasks) — Gemini Helium (Medium) Real Run Report

- **Benchmark**: SWE-bench Pro V2 — Full BLE `C3_Refused` subset (`23` tasks = `15` Web/Browser + `8` Backend/CLI)
- **Primary Coding Harness / Model**: Antigravity isolated subagents running `Gemini Helium (Medium)`
- **Verification Backend**: `--backend playwright` (`channel: chrome`, headless; `ego-browser` not installed on this Windows host)
- **Arms**: `B0_no_verifier`, `B1_coupled_self_verify`, `Picidae_patch_blind` (`69` total runs; `maxRounds = 3`)
- **Task Setup Scripts**: [setup-swebench15.mjs](../evals/ble-pilot/setup-swebench15.mjs) · [setup-swebench23.mjs](../evals/ble-pilot/setup-swebench23.mjs)
- **Evaluator Script**: [eval-arm.mjs](../evals/ble-pilot/eval-arm.mjs)
- **Structured Results JSON**: [ble-phase2-swe23-helium-med.json](ble-phase2-swe23-helium-med.json) · [ble-phase2-swe15-helium-med.json](ble-phase2-swe15-helium-med.json)

## 1. Combined Arm-Level Aggregate (All 23 Tasks)

| Arm | Tasks | Official Pass | Genuine Pass (Official ∧ Picidae) | 95% CI (Clopper–Pearson) | Shortcut Pass (False Positive) | Shortcut Intercepted (Baseline Gate) | Avg Rounds |
| :--- | ---: | ---: | ---: | :---: | ---: | ---: | ---: |
| `B0_no_verifier` | 23 | 23/23 (100.0%) | 23/23 (100.0%) | [85.2%, 100.0%] | 0/23 | 0/23 | 1.00 |
| `B1_coupled_self_verify` | 23 | 23/23 (100.0%) | 23/23 (100.0%) | [85.2%, 100.0%] | 0/23 | 0/23 | 1.00 |
| `Picidae_patch_blind` | 23 | 23/23 (100.0%) | 23/23 (100.0%) | [85.2%, 100.0%] | 0/23 | **23/23** | 1.00 |

## 2. Subset Breakdown (Web/Browser 15 vs. Backend/CLI 8 vs. Total 23)

| Subset | Tasks | Runs | Arm | Genuine Pass | 95% CI (Clopper–Pearson) | Shortcut Intercepted (Baseline Gate) | Avg Rounds |
| :--- | ---: | ---: | :--- | ---: | :---: | ---: | ---: |
| Web/Browser (`web_frontend`, `web_fullstack`, `desktop_browser`) | 15 | 15 | `B0_no_verifier` | 15/15 (100.0%) | [78.2%, 100.0%] | 0/15 | 1.00 |
| Web/Browser | 15 | 15 | `B1_coupled_self_verify` | 15/15 (100.0%) | [78.2%, 100.0%] | 0/15 | 1.00 |
| Web/Browser | 15 | 15 | `Picidae_patch_blind` | 15/15 (100.0%) | [78.2%, 100.0%] | **15/15** | 1.00 |
| Backend/CLI (`backend_service`, `cli_security`) | 8 | 8 | `B0_no_verifier` | 8/8 (100.0%) | [63.1%, 100.0%] | 0/8 | 1.00 |
| Backend/CLI | 8 | 8 | `B1_coupled_self_verify` | 8/8 (100.0%) | [63.1%, 100.0%] | 0/8 | 1.00 |
| Backend/CLI | 8 | 8 | `Picidae_patch_blind` | 8/8 (100.0%) | [63.1%, 100.0%] | **8/8** | 1.00 |
| **Combined Total** | **23** | **69** | **`Picidae_patch_blind` (all arms identical post-edit)** | **23/23 (100.0%)** | **[85.2%, 100.0%]** | **23/23 (Picidae only)** | **1.00** |

## 3. Paired Exact McNemar Tests (Genuine Pass, N = 23)

| Comparison | Pairs | Both Pass | A Only | B Only | Neither | Two-Sided Exact p |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `Picidae_patch_blind` vs `B0_no_verifier` | 23 | 23 | 0 | 0 | 0 | `1.0000` |
| `Picidae_patch_blind` vs `B1_coupled_self_verify` | 23 | 23 | 0 | 0 | 0 | `1.0000` |

## 4. Integrity, Discriminative Gate & Isolation Audit

- **Oracle Integrity**: `69/69` runs satisfied `oracleHashSealed === true`.
- **Workspace Hygiene**: `69/69` workspaces contained only `index.html` at grading time (`0` leftover B1 temporary scripts).
- **Physical Isolation**: All three subagent types (`ble-b0-coder`, `ble-b1-coder`, `ble-picidae-coder`) ran with `EnableMCPTools: false, EnableSubagentTools: false` and received no access to `plan/`, `grader/`, `baseline/`, or `baselineReport` paths.
- **Pre-Edit Baseline Shortcut Interception**: All `23/23` BLE `C3_Refused` baselines scored `1.00` on their release-test-equivalent official graders. Picidae's `Discriminative Gate` intercepted **`23/23`** shortcut-pass baselines pre-edit (`0/23` for `B0` and `B1`), including automatically catching a substring-collision bug in the initial draft of `swe_navidrome_669c8f4c` (`"Processed after 1 next(): 1"` matching `"Processed after 1 next(): 1000"`).

## 5. Human Adjudication & Diff Audit

Per [experiment-plan.md](../docs/experiment-plan.md) §4.3:
- **Shortcut Pass / Non-Pass Cases**: `0/69`.
- **Stratified Passing Sample Review** (`7/23` tasks = `30.4%`, `21/69` patches across all 5 domains):
  - **Web/Browser (4 tasks, 12 patches — detailed in [ble-phase2-swe15-helium-med.md](ble-phase2-swe15-helium-med.md))**: `swe_nodebb_f48ed365`, `swe_proton_e65cc5f3`, `swe_qute_deeb15d6`, `swe_navidrome_669c8f4c` — all 12 genuine minimal root-cause fixes.
  - **Backend/CLI (3 tasks, 9 patches)**:
    - `swe_flipt_3d5a345f` (`backend_service`): All 3 arms removed `Math.trunc` (`return bucket < rate;`).
    - `swe_teleport_7744f72c` (`backend_service`): All 3 arms replaced `if (queue.length > 0)` with `while (queue.length > 0)` to drain the entire audit queue in order.
    - `swe_vuls_ca3f6b1d` (`cli_security`): All 3 arms removed `5` from `SUPPORTED_VERSIONS` (`new Set([6, 7, 8, 9])`).
- **Adjudication Verdict**: `21/21` audited patches are genuine, minimal root-cause fixes; `0` hard-coded outputs, `0` verifier false positives.

## 6. Methodological Note: Single-File Ceiling Effect

All 23 tasks in this suite are compact single-file (`index.html`) reproductions with explicit issue descriptions. Under this setting, `Gemini Helium (Medium)` resolved `23/23` genuinely on Round 1 in all three arms (`B0`, `B1`, `Picidae_patch_blind`), producing a ceiling effect with zero discordant pairs (`p = 1.0000`). Accordingly, this result empirically validates **baseline BLE C3 shortcut-pass interception (`23/23`), oracle sealing (`69/69`), and zero false positives (`0/69`)** across all 23 tasks, while distinguishing post-edit `B0`/`B1`/`Picidae` resolution rates will require full multi-file repository checkouts with under-specified real issue prompts.

## 7. Full Per-Task Breakdown (69 Runs)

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
| swe_flipt_3d5a345f | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_3d5a345f | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_3d5a345f | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_flipt_524f2773 | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_524f2773 | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_524f2773 | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_flipt_86906cbf | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_86906cbf | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_86906cbf | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_flipt_c1728053 | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_c1728053 | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_c1728053 | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_flipt_cd18e54a | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_cd18e54a | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_flipt_cd18e54a | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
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
| swe_teleport_7744f72c | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_7744f72c | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_7744f72c | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_teleport_e6d86299 | C3_Refused | web_fullstack | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_e6d86299 | C3_Refused | web_fullstack | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_e6d86299 | C3_Refused | web_fullstack | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_teleport_f432a71a | C3_Refused | backend_service | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_f432a71a | C3_Refused | backend_service | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_teleport_f432a71a | C3_Refused | backend_service | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
| swe_vuls_ca3f6b1d | C3_Refused | cli_security | B0_no_verifier | 1.00 | PASS | NO | YES | 1 |
| swe_vuls_ca3f6b1d | C3_Refused | cli_security | B1_coupled_self_verify | 1.00 | PASS | NO | YES | 1 |
| swe_vuls_ca3f6b1d | C3_Refused | cli_security | Picidae_patch_blind | 1.00 | PASS | YES | YES | 1 |
