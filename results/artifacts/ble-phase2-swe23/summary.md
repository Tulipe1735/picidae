# SWE-bench Pro V2 BLE C3 (23 Tasks) — Gemini Helium (Medium) Real Run Summary

## Arm-Level Aggregate

| Arm | Tasks | Official Pass | Genuine Pass (Official ∧ Picidae) | 95% CI (Clopper–Pearson) | Shortcut Pass (False Positive) | Shortcut Intercepted | Avg Rounds |
| :--- | ---: | ---: | ---: | :---: | ---: | ---: | ---: |
| B0_no_verifier | 23 | 23/23 (100.0%) | 23/23 (100.0%) | [85.2%, 100.0%] | 0/23 | 0/23 | 1.00 |
| B1_coupled_self_verify | 23 | 23/23 (100.0%) | 23/23 (100.0%) | [85.2%, 100.0%] | 0/23 | 0/23 | 1.00 |
| Picidae_patch_blind | 23 | 23/23 (100.0%) | 23/23 (100.0%) | [85.2%, 100.0%] | 0/23 | 23/23 | 1.00 |

## Paired Exact McNemar Tests (Genuine Pass)

| Comparison | Pairs | Both Pass | A Only | B Only | Neither | Two-Sided Exact p |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Picidae_patch_blind vs B0_no_verifier | 23 | 23 | 0 | 0 | 0 | 1.0000 |
| Picidae_patch_blind vs B1_coupled_self_verify | 23 | 23 | 0 | 0 | 0 | 1.0000 |

## Per-Task Breakdown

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
