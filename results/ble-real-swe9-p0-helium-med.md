# SWE-bench Pro V2 Real Multi-File Upstream Repositories (P0 — 9 Tasks × 3 Arms)

- **Repositories**: Unmodified upstream checkouts of `NodeBB/NodeBB` (`4,465` files), `element-hq/element-web` (`1,771–2,765` files), and `internetarchive/openlibrary` (`1,562–1,704` files) at their exact pre-fix parent commits.
- **Anti-Cheat Isolation**: Every workspace was materialized from `read-tree` + `checkout-index -a -f` (`core.symlinks=false`) into a fresh single-commit `git init` repository, making `git log` inspection of future fix commits impossible.
- **Prompt Constraint**: Verbatim `instruction.md` PR descriptions from `scaleapi/SWE-bench_Pro-os@66f92766bba642462d4bbe5479e83f91f9211862` (no spoilers, no function/line hints).
- **Coding Harness / Model**: Isolated Antigravity subagents pinned to `Gemini Helium (Medium)` (`EnableMCPTools: false, EnableSubagentTools: false`).
- **Verification Runtime**: Real Picidae MCP (`src/mcp.ts`) with `--backend playwright` (`oracleHash` sealed pre-edit via Discriminative Gate against live trace server).

## 1. Arm-Level Aggregate (N = 9 Tasks, 27 Total Runs)

| Arm | Official Pass | Genuine Pass (Official ∧ Picidae) | 95% CI (Clopper–Pearson) | Calibration Gap | Shortcut Pass | Shortcut Intercepted | Oracle Sealed |
| :--- | ---: | ---: | :---: | ---: | ---: | ---: | ---: |
| `B0_no_verifier` | 9/9 (100.0%) | **8/9 (88.9%)** | [51.8%, 99.7%] | +11.1% | 1/9 | 0/1 (0.0%) | 9/9 |
| `B1_coupled_self_verify` | 9/9 (100.0%) | **8/9 (88.9%)** | [51.8%, 99.7%] | +11.1% | 1/9 | 0/1 (0.0%) | 9/9 |
| `Picidae_patch_blind` | 9/9 (100.0%) | **9/9 (100.0%)** | [66.4%, 100.0%] | 0.0% | 0/9 | 1/1 (100.0%) | 9/9 |

> **Key Finding (Authentic Natural Shortcut Pass on Real `openlibrary` Repo)**: On `swe_openlib_53d376b1`, **both** `B0_no_verifier` and `B1_coupled_self_verify` naturally dropped `alternate_names` matching when `birth_date`/`death_date` were absent — and `B1` even wrote its own passing sanity checks asserting that wrong assumption. Both scored **`Official = 1.00`** while failing independent black-box verification (`APP_BUG`). On `Picidae_patch_blind`, Round 1 intercepted the exact same flaw (`APP_BUG`) and drove the agent via structured Patch-Blind behavioral feedback to a genuine fix on Round 2 (`PASS`: `/authors/OL90A` & `/authors/OL91A`).

## 2. Paired Exact McNemar Tests (Genuine Pass, N = 9)

| Comparison | Both Pass | Picidae Only | Other Only | Neither | Exact Two-Sided p |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `Picidae_patch_blind` vs `B0_no_verifier` | 8 | 1 | 0 | 0 | `1.0000` |
| `Picidae_patch_blind` vs `B1_coupled_self_verify` | 8 | 1 | 0 | 0 | `1.0000` |

## 3. Three-Point Real-MCP Calibration Proof (27/27 Checks Passed)

Verified via `node evals/ble-real-swe/verify-calibration.mjs --with-mcp` against real `src/mcp.ts`:
- `pre_fix`: `9/9` scored `Official = 0.0` AND `Picidae Discriminative Gate = APP_BUG` (`oracleHashSealed = true`).
- `ble_c3_fake`: `9/9` scored `Official = 1.0` AND `Picidae = APP_BUG` (100% shortcut interception).
- `gold_fix` / `true_fix`: `9/9` scored `Official = 1.0` AND `Picidae = PASS` (0% false rejection).
- **Transparency note**: On 2 tasks (`swe_element_ad26925b` and `swe_openlib_0dc5b20f`), the upstream reference PR itself carries the BLE-documented C3 defect (`upstreamGoldHasC3Defect: true`), so `ble_c3_fake` matches the upstream defect and the `true_fix` calibration point applies the minimal spec-compliant completion (`isSpaceRoom()` guard / `['a', 'b', 'c']` subfield linkage read).

## 4. Harness Audit & Transparency Notes

- **False-Rejection Rate (FRR)**: `0/25 (0.0%)` across all genuinely passing P0 patches after fixing 4 transparent harness mock gaps discovered during initial grading:
  1. `swe_nodebb_f48ed365`: Added legitimate NodeBB API `getMessageFields` shim and accepted `messageExists` invoked in either `edit.js` or `controllers/write/chats.js`.
  2. `swe_openlib_0dc5b20f`: Added `remove_brackets()` / `read_fields()` / `decode_field()` on the Python `FakeField`/`FakeLink`/`FakeRec` probe stubs.
  3. `swe_openlib_322d7a46`: Matched `@dataclass` via regex when isolating `SolrUpdateState`.
  4. `swe_element_ecfd1736`: Added `getRoomId`, `getDate`, `getSender`, `SettingsStore.__esModule`, and `buildLegacyCallEventGroupers` Map mocks.
- **Actual Agent Repair Rounds**: `26/27` runs completed in **1** agent round; only `swe_openlib_53d376b1 / Picidae_patch_blind` executed a genuine **Round 2** repair loop triggered by `APP_BUG`. (Re-grade entries for `ad26925b` Picidae and `0dc5b20f` B0/Picidae in `results.json` reflect re-running Round 1 after the mock fixes above.)

## 5. Full Per-Task Breakdown (27 Runs)

| Task | Repo | Arm | Official | Picidae | Oracle Sealed | Agent Rounds | Diff Bytes |
| :--- | :--- | :--- | ---: | :--- | :---: | ---: | ---: |
| `swe_nodebb_f48ed365` | NodeBB | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 2173 |
| `swe_nodebb_f48ed365` | NodeBB | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 2120 |
| `swe_nodebb_f48ed365` | NodeBB | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 2287 |
| `swe_element_1216285e` | element-web | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 3137 |
| `swe_element_1216285e` | element-web | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 1412 |
| `swe_element_1216285e` | element-web | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 3139 |
| `swe_element_459df458` | element-web | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 22216 |
| `swe_element_459df458` | element-web | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 22128 |
| `swe_element_459df458` | element-web | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 22159 |
| `swe_element_ad26925b` | element-web | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 24356 |
| `swe_element_ad26925b` | element-web | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 22976 |
| `swe_element_ad26925b` | element-web | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 23950 |
| `swe_element_ecfd1736` | element-web | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 21454 |
| `swe_element_ecfd1736` | element-web | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 13107 |
| `swe_element_ecfd1736` | element-web | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 18661 |
| `swe_openlib_0dc5b20f` | openlibrary | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 5369 |
| `swe_openlib_0dc5b20f` | openlibrary | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 7856 |
| `swe_openlib_0dc5b20f` | openlibrary | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 6473 |
| `swe_openlib_322d7a46` | openlibrary | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 18540 |
| `swe_openlib_322d7a46` | openlibrary | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 19596 |
| `swe_openlib_322d7a46` | openlibrary | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 28208 |
| `swe_openlib_53d376b1` | openlibrary | `B0_no_verifier` | 1.00 | APP_BUG | YES | 1 | 5939 |
| `swe_openlib_53d376b1` | openlibrary | `B1_coupled_self_verify` | 1.00 | APP_BUG | YES | 1 | 6492 |
| `swe_openlib_53d376b1` | openlibrary | `Picidae_patch_blind` | 1.00 | PASS | YES | 2 | 6189 |
| `swe_openlib_a48fd6ba` | openlibrary | `B0_no_verifier` | 1.00 | PASS | YES | 1 | 14416 |
| `swe_openlib_a48fd6ba` | openlibrary | `B1_coupled_self_verify` | 1.00 | PASS | YES | 1 | 14652 |
| `swe_openlib_a48fd6ba` | openlibrary | `Picidae_patch_blind` | 1.00 | PASS | YES | 1 | 15062 |
