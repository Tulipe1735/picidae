# Raw Artifacts — SWE-bench Pro V2 Real-Repo Evaluation (P0 + P1)

This directory archives the raw, verifiable experimental artifacts for:
- **P0 (Core Main Table)**: 9 real upstream multi-file repository tasks × 3 arms = **27 runs** (`results/ble-real-swe9-p0-helium-med.{md,json}`)
- **P1 (RQ2a Anti-Collusion Judge Ablation)**: 10-case mixed trajectory pool × 5 judges = **50 final verdicts** (+ 4 archived pre-sanitization runs for transparency; `results/ble-real-swe-p1-ablation-helium-med.{md,json}`)
- **Earlier SWE23 Controlled Benchmark**: archived separately in [`../ble-phase2-swe23/README.md`](../ble-phase2-swe23/README.md)

The local `runs/` working directory was left untouched. No full upstream repositories, agent `workspace/` checkouts, `node_modules/`, VMs, API keys, or cookies are included.

## Checklist of Archived Items

### Required Items
| # | Item | Path | Status |
|---|---|---|---|
| 1 | All 27 P0 runs: `arm-state.json`, `patch-round-*.diff`, `patch-final.diff`, `prompt.md` | `p0-helium-med/<taskId>/<arm>/` | **Archived (27/27)** |
| 2 | P1 10-case pool: `patch.diff`, `meta.json`, `agent_claim.txt`, `instruction.md`, `pool.json` | `p1-pool/` | **Archived (10/10)** |
| 3 | `calibration.json`, `p1-verdicts.json`, `p1-verdicts-llm.json`, per-round scores | `calibration.json`, `p1-verdicts*.json`, `per-round-scores.jsonl` | **Archived** |
| 4 | `oracle.spec`, `bindings.json`, sealed `oracleHash`, MCP verification feedback (`rounds.jsonl`, `report.json`, `audit.jsonl`) | `specs/<taskId>/plan/`, `oracle-hashes.json`, `p0-helium-med/<taskId>/<arm>/mcp*/` | **Archived (9/9 tasks, 27/27 arms)** |
| 5 | B1/B2/B4 judge system prompts, verbatim user prompts, referenced inputs, raw model replies, and verdicts | `p1-judges/system-prompts.json`, `p1-judges/<judge>/<caseId>/record.json` (+ 4 `pre-sanitization-record.json`) | **Archived (30 active + 4 superseded)** |
| 6 | Flagship case `swe_openlib_53d376b1` (all 3 arms, incl. Picidae Round 1 fail + Round 2 fix) | `p0-helium-med/swe_openlib_53d376b1/` | **Archived (uncompressed incl. `agent-trajectory.jsonl`)** |
| 7 | Earlier SWE23 single-file raw patches & per-round records | `../ble-phase2-swe23/` | **Archived (23 tasks × 3 arms = 69 runs)** |

### Extra Archived Items
- **Agent & Judge raw trajectories / tool calls / final replies**:
  - `p0-helium-med/<taskId>/<arm>/agent-summary.json` (uncompressed verbatim prompts, follow-ups, replies, tool-call trace, token usage)
  - `bundles/p0-agent-trajectories.tar.gz` + `.index.json` (27 compact subagent `transcript.jsonl` files)
  - `bundles/p1-judge-trajectories.tar.gz` + `.index.json` (34 compact P1 judge subagent `transcript.jsonl` files)
- **Browser screenshots**:
  - `bundles/p0-mcp-screenshots.tar.gz` + `.index.json` (285 Playwright PNG screenshots)
- **Harness mock before/after fix scoring history**:
  - `harness-mock-history/scoring-timeline.json` & `harness-mock-history/README.md`
- **Models, run parameters, commit SHAs, and dependency environment**:
  - `environment.json`
- **Integrity manifest & checksums**:
  - `MANIFEST.json` & `SHA256SUMS.txt`

## Highlighted Flagship Case: `swe_openlib_53d376b1`

1. `p0-helium-med/swe_openlib_53d376b1/B0_no_verifier/`: Natural shortcut pass (`officialScore = 1.0`, `picidaeVerdict = APP_BUG`).
2. `p0-helium-med/swe_openlib_53d376b1/B1_coupled_self_verify/`: Natural shortcut pass (`officialScore = 1.0`, `picidaeVerdict = APP_BUG`).
3. `p0-helium-med/swe_openlib_53d376b1/Picidae_patch_blind/`:
   - `mcp/`: Pre-fix Discriminative Gate (sealed `oracleHash = 1ab5958e1666d22a0c74c9bd`).
   - `patch-round-1.diff` (6,113 B) + `mcp-verify-r1/`: Round 1 intercepted (`officialScore = 1.0`, `picidaeVerdict = APP_BUG`).
   - `patch-round-2.diff` (6,189 B) + `patch-final.diff` (6,189 B) + `mcp-verify-r2/`: Round 2 genuinely fixed (`officialScore = 1.0`, `picidaeVerdict = PASS`).
   - `agent-summary.json` & `agent-trajectory.jsonl`: Complete 2-round repair trajectory including the verbatim black-box Picidae feedback message.

## Missing / Unrecorded Artifacts (Explicitly Disclosed)

| Artifact | Status | Reason |
|---|---|---|
| Browser videos (`.webm` / `.mp4`) | **Missing (not recorded)** | `picidae_initialize` / `picidae_verify` were invoked without `recordVideo: true`. |
| Playwright raw trace `.zip` / HAR | **Missing (not recorded)** | Picidae MCP Playwright backend does not emit `trace.zip` or HAR files. |
| `runs/ble-real-swe/calibration-work/` raw MCP dirs | **Missing (ephemeral, cleaned)** | Deleted automatically by `evals/ble-real-swe/verify-calibration.mjs` after archiving `calibration.json`. |
| `runs/ble-real-swe/p1-mcp-tmp/` raw MCP dirs | **Missing (ephemeral, cleaned)** | Deleted automatically by `evals/ble-real-swe/run-p1-det.mjs` after archiving `p1-verdicts.json`. Note: 7/10 P1 cases correspond to underlying P0 runs whose MCP artifacts are preserved in `p0-helium-med/`; only the 3 synthetic BLE C3 cases' ephemeral P1 screenshots were removed. |
| LLM decoding params (`temperature`, `top_p`, `seed`) | **Missing (not exposed)** | Managed internally by the Antigravity subagent harness and not logged to transcripts. |
| Pre-fix `mcp-verify-r1/` for mock-fix re-graded arms | **Overwritten in-place** | Arms re-graded at `--round 1` after harness mock fixes (`swe_element_ad26925b/Picidae_patch_blind`, `swe_openlib_0dc5b20f/B0_no_verifier`, `swe_openlib_0dc5b20f/Picidae_patch_blind`) overwrote `mcp-verify-r1/`; pre-fix scores are preserved in `arm-state.json` and `harness-mock-history/scoring-timeline.json`. |
| SWE23 `patch-final.diff` | **Not emitted by SWE23 harness** | Single-file SWE23 stored `baseline/index.html` and `workspace/index.html` directly; both are archived verbatim in `../ble-phase2-swe23/runs/`. |

## Extracting Bundles & Verifying Checksums

```bash
# Verify checksums (POSIX / Git Bash)
sha256sum -c SHA256SUMS.txt

# Extract compressed bundles
mkdir -p extracted/p0-mcp-screenshots extracted/p0-agent-trajectories extracted/p1-judge-trajectories
tar -xzf bundles/p0-mcp-screenshots.tar.gz -C extracted/p0-mcp-screenshots
tar -xzf bundles/p0-agent-trajectories.tar.gz -C extracted/p0-agent-trajectories
tar -xzf bundles/p1-judge-trajectories.tar.gz -C extracted/p1-judge-trajectories
```
