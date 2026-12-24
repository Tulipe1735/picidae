"""
Antigravity run_workflow script for the 15-task Pilot (10 CUA-SWE Web + 5 SWE-bench_Multimodal).
Runs 3 controlled arms using model="inherit" (Gemini Neon Medium):
  1. code_only
  2. coupled_cua
  3. picidae_rsi (Patch-Blind Gen-1 Discriminative Gate + Parallel N=2 + Monotonic RSI / Differential Co-Evolution)
"""

import asyncio
import json
import os
import traceback
from pathlib import Path

ROOT = Path(WORKSPACES[0])
PREPARED_PATH = ROOT / "runs" / "pilot-workspaces" / "prepared-tasks.json"
RESULTS_DIR = ROOT / "runs" / "pilot-results"
RESULTS_DIR.mkdir(parents=True, exist_ok=True)
OUT_FILE = RESULTS_DIR / "pilot-workflow-results.json"

data = json.loads(PREPARED_PATH.read_text(encoding="utf-8"))
all_tasks = data["tasks"]

# Allow optional filtering via Args (e.g. {"limit": 15, "task_ids": [...], "batch_size": 3})
task_ids_filter = set(args.get("task_ids", [])) if isinstance(args, dict) and args.get("task_ids") else None
tasks = [t for t in all_tasks if (not task_ids_filter or t["id"] in task_ids_filter)]
if isinstance(args, dict) and args.get("limit"):
    tasks = tasks[: int(args["limit"])]
batch_size = int(args.get("batch_size", 3)) if isinstance(args, dict) else 3

# Load existing results so reruns resume cleanly
if OUT_FILE.exists():
    results_state = json.loads(OUT_FILE.read_text(encoding="utf-8"))
else:
    results_state = {"model": "Gemini Neon (Medium)", "tasks": {}}


def save_state():
    OUT_FILE.write_text(json.dumps(results_state, indent=2) + "\n", encoding="utf-8")


CODE_SCHEMA = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["done", "failed"]},
        "summary": {"type": "string"},
        "changedFiles": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["status", "summary", "changedFiles"],
}

COUPLED_SCHEMA = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["done", "failed"]},
        "summary": {"type": "string"},
        "changedFiles": {"type": "array", "items": {"type": "string"}},
        "guiChecksRun": {"type": "integer"},
    },
    "required": ["status", "summary", "changedFiles", "guiChecksRun"],
}

VERIFIER_GEN1_SCHEMA = {
    "type": "object",
    "properties": {
        "discriminativeGatePassed": {"type": "boolean"},
        "verifierScript": {"type": "string"},
        "oracleHash": {"type": "string"},
        "buggyFailureEvidence": {"type": "string"},
        "screenshots": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["discriminativeGatePassed", "verifierScript", "oracleHash", "buggyFailureEvidence", "screenshots"],
}

RSI_CANDIDATE_SCHEMA = {
    "type": "object",
    "properties": {
        "gen1Passed": {"type": "boolean"},
        "summary": {"type": "string"},
        "changedFiles": {"type": "array", "items": {"type": "string"}},
        "observationSummary": {"type": "string"},
        "screenshots": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["gen1Passed", "summary", "changedFiles", "observationSummary", "screenshots"],
}

RSI_REFINER_SCHEMA = {
    "type": "object",
    "properties": {
        "evolved": {"type": "boolean"},
        "generation": {"type": "integer"},
        "reason": {"type": "string", "enum": ["none", "differential_refinement", "pass_then_probe"]},
        "needsRepairTurn": {"type": "boolean"},
        "targetCandidate": {"type": "string", "enum": ["c1", "c2"]},
        "gen2VerifierScript": {"type": "string"},
        "gen2Feedback": {"type": "string"},
        "rationale": {"type": "string"},
    },
    "required": [
        "evolved",
        "generation",
        "reason",
        "needsRepairTurn",
        "targetCandidate",
        "gen2VerifierScript",
        "gen2Feedback",
        "rationale",
    ],
}


def task_env_hint(t):
    if t["benchmark"] == "cua-swe-web":
        return (
            f"Benchmark: CUA-SWE (Web)\n"
            f"Launch command: `{t['launch']}`\n"
            f"Start URL: `{t['startUrl']}`\n"
            f"Viewport: `{t['viewport']}`\n"
            f"Build command(s): `{', '.join(t.get('buildVerifiers') or ['npm run build'])}`\n"
        )
    return (
        f"Benchmark: SWE-bench_Multimodal ({t['repo']})\n"
        f"This is a frontend JS/TS library repository. You can run `npm test` or render a minimal HTML repro page in headless Playwright (`c:/projects/picidae/node_modules/playwright-core`).\n"
    )


async def run_code_only(t):
    ws = t["workspaces"]["code_only"]
    prompt = f"""[Code-Only Arm] Task: {t['id']}
Workspace: {ws}
{task_env_hint(t)}
Issue / Instruction:
{t['instruction']}

STRICT ARM RULES (Code-Only):
1. Work ONLY inside `{ws}`. Do NOT inspect any other directories under `runs/` or `evals/`.
2. Do NOT launch a browser, Playwright, screenshots, or Picidae GUI verification. You are strictly testing Code-Only capability.
3. Read the repository source code, diagnose the root cause, edit the source files directly, and verify with build/unit tests (`npm run build` / `npm test`) if available.
4. Keep changes minimal, clean, and faithful to the issue. Call `finish` with status, summary, and changedFiles.
"""
    return await agent(prompt, schema=CODE_SCHEMA, role=f"Code-only: {t['id']}", model="inherit")


async def run_coupled_cua(t):
    ws = t["workspaces"]["coupled_cua"]
    shots_dir = str(RESULTS_DIR / "coupled-shots" / t["id"])
    prompt = f"""[Coupled Hybrid CUA Arm] Task: {t['id']}
Workspace: {ws}
Screenshots directory: {shots_dir}
{task_env_hint(t)}
Issue / Instruction:
{t['instruction']}

ARM RULES (Coupled Hybrid CUA):
1. Work ONLY inside `{ws}` (and save any screenshots to `{shots_dir}`). Do NOT inspect any other directories under `runs/` or `evals/`.
2. You have BOTH code-editing tools AND headless browser GUI inspection via Playwright (`c:/projects/picidae/node_modules/playwright-core`).
3. CRITICAL Windows process-exit rule: whenever you start a local dev server inside a Node script, ALWAYS wrap it in `try {{ ... }} finally {{ spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F']); process.exit(exitCode); }}` and set a 45-second hard timeout (`setTimeout(() => process.exit(1), 45000).unref()`), so the command NEVER hangs waiting on Vite/Node child handles!
4. Capture screenshots and inspect them with `read_file` to diagnose visual/layout/interactive failures, edit the code, and re-verify in headless Playwright + build checks.
5. Delete any temporary scripts you created inside `{ws}` before calling `finish` (keep only clean source code edits). You MUST end by calling the `finish` tool with valid JSON.
"""
    return await agent(prompt, schema=COUPLED_SCHEMA, role=f"Coupled CUA: {t['id']}", model="inherit")


async def run_picidae_rsi(t):
    ws_c1 = t["workspaces"]["picidae_rsi_c1"]
    ws_c2 = t["workspaces"]["picidae_rsi_c2"]
    v_dir = RESULTS_DIR / "rsi-verifiers" / t["id"]
    v_dir.mkdir(parents=True, exist_ok=True)
    v_dir_str = str(v_dir)

    # Stage 1: Patch-Blind Gen-1 Verifier Bootstrap (Discriminative Gate)
    gen1_prompt = f"""[Picidae Patch-Blind Gen-1 Bootstrap] Task: {t['id']}
Buggy Baseline Workspace (READ-ONLY — DO NOT EDIT ANY REPO FILES): {ws_c1}
Verifier Output Directory: {v_dir_str}
{task_env_hint(t)}
Issue / Instruction:
{t['instruction']}

YOUR ROLE (Patch-Blind Independent Verifier — Generation 1):
1. Do NOT edit any files inside `{ws_c1}`. You are building an independent verifier strictly from the Issue description and live GUI behavior.
2. Write a self-contained Node verification script `{v_dir_str}/verify_gen1.mjs` that:
   - Accepts a target workspace directory as `process.argv[2]` and an output screenshot directory as `process.argv[3]`.
   - Starts the app server (if CUA-SWE Web) OR renders a minimal HTML reproduction harness using the target workspace's built bundle (if SWE-bench_Multimodal), in the SAME process tree, and ALWAYS cleans up with `spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'])` + `process.exit(code)` in `finally` AND a 45-second hard watchdog timer so it NEVER hangs on Windows!
   - Uses `playwright-core` from `c:/projects/picidae/node_modules/playwright-core` (Chromium headless) to reproduce the exact user scenario from the issue, captures before/after PNG screenshots into `process.argv[3]`, checks DOM/layout/bounding-box/console/state assertions representing the EXPECTED FIXED behavior, prints a concise JSON verdict to stdout, and exits 0 ONLY if all assertions pass (non-zero on failure).
3. Run `node "{v_dir_str}/verify_gen1.mjs" "{ws_c1}" "{v_dir_str}/buggy-shots"` against the buggy baseline and verify the **Discriminative Gate**: it MUST FAIL on the buggy build (proving it actually reproduces the bug!). Inspect the screenshot(s) with `read_file` to confirm.
4. Compute the SHA-256 hash (first 24 hex chars) of `{v_dir_str}/verify_gen1.mjs` and return it in `oracleHash`.
"""
    gen1 = await agent(gen1_prompt, schema=VERIFIER_GEN1_SCHEMA, role=f"Picidae Gen-1: {t['id']}", model="inherit")

    # Stage 2: Parallel N=2 Candidate Fixing against immutable Gen-1 Oracle
    def make_candidate_prompt(cid, ws, strategy_hint):
        shots = str(v_dir / f"{cid}-gen1-shots")
        return f"""[Picidae RSI Candidate {cid.upper()}] Task: {t['id']}
Workspace: {ws}
Independent Gen-1 Verifier Script (IMMUTABLE — DO NOT EDIT): {gen1['verifierScript']}
Gen-1 Oracle Hash: {gen1['oracleHash']}
Buggy Baseline Failure Evidence:
{gen1['buggyFailureEvidence']}
{task_env_hint(t)}
Issue / Instruction:
{t['instruction']}

Strategy Hint: {strategy_hint}

RULES:
1. Work ONLY inside `{ws}`. NEVER modify `{gen1['verifierScript']}` or inspect other candidate workspaces.
2. Fix the root cause cleanly in `{ws}` and run build checks.
3. Verify your fix by running: `node "{gen1['verifierScript']}" "{ws}" "{shots}"`
4. Iterate until Gen-1 passes (or you exhaust reasonable attempts). Remove any temporary files inside `{ws}` before calling `finish`.
"""

    c1_res = await agent(
        make_candidate_prompt(
            "c1",
            ws_c1,
            "Focus on the cleanest minimal root-cause fix preserving all existing architecture and edge cases.",
        ),
        schema=RSI_CANDIDATE_SCHEMA,
        role=f"Picidae C1: {t['id']}",
        model="inherit",
    )
    c2_res = await agent(
        make_candidate_prompt(
            "c2",
            ws_c2,
            "Think carefully about layout/state/timing/resize edge cases and verify both direct and secondary interactions.",
        ),
        schema=RSI_CANDIDATE_SCHEMA,
        role=f"Picidae C2: {t['id']}",
        model="inherit",
    )

    # Stage 3: AGGRESSIVE Patch-Blind Monotonic RSI + Differential Co-Evolution (Gen 1 -> Gen 2)
    refiner_prompt = f"""[Picidae AGGRESSIVE Patch-Blind RSI Refiner] Task: {t['id']}
Verifier Output Directory: {v_dir_str}
Gen-1 Verifier Script: {gen1['verifierScript']}
Candidate 1 Workspace (DO NOT READ CODE DIFFS): {ws_c1}
Candidate 2 Workspace (DO NOT READ CODE DIFFS): {ws_c2}

Issue / Instruction:
{t['instruction']}

Candidate 1 Gen-1 Result:
- gen1Passed: {c1_res['gen1Passed']}
- observationSummary: {c1_res['observationSummary']}
- screenshots: {json.dumps(c1_res['screenshots'])}

Candidate 2 Gen-1 Result:
- gen1Passed: {c2_res['gen1Passed']}
- observationSummary: {c2_res['observationSummary']}
- screenshots: {json.dumps(c2_res['screenshots'])}

YOUR ROLE (AGGRESSIVE Patch-Blind Monotonic RSI + Differential Co-Evolution):
Do NOT be passive! Passing Gen-1 is NOT enough—candidates routinely overfit to Gen-1's happy path while hiding subtle geometry/pixel/state/edge-case bugs.
1. You are STRICTLY Patch-Blind: NEVER read source code or git diffs in `{ws_c1}` or `{ws_c2}`.
2. You MUST write and execute a strictly harder adversarial Gen-2 probe script `{v_dir_str}/verify_gen2.mjs` (monotonically preserving ALL Gen-1 checks PLUS >= 3 brand-new adversarial probes derived strictly from the Issue Instruction):
   - Probe Category 1 (Exact Geometry & Computed-Style Precision): measure exact `getComputedStyle` offsets (`left`, `top`, `width`, `height`), exact `getBoundingClientRect()` alignment/margins/overflow/clipping, sticky/fixed header or column pixel offsets (no tolerance for subtle 2-8px drift!), and SVG/Canvas dimensions across multiple viewports.
   - Probe Category 2 (Adversarial Interaction & Round-Trip Stress): test rapid resize back-and-forth, scroll + reopen, clear/blur/refocus, keyboard-only navigation, repeated state transitions, boundary/edge inputs, and secondary controls explicitly mentioned as "preserve ..." in the instruction.
   - Probe Category 3 (Differential Telemetry): output a JSON telemetry dump of exact computed geometry + DOM state + console errors + screenshots so you can compare Candidate 1 vs Candidate 2 side-by-side!
   - Always include Windows process-tree cleanup (`spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'])` + `process.exit(code)` in `finally` + 45s watchdog timer).
3. Run `{v_dir_str}/verify_gen2.mjs` on BOTH `{ws_c1}` (shots -> `{v_dir_str}/c1-gen2-shots`) AND `{ws_c2}` (shots -> `{v_dir_str}/c2-gen2-shots`), and inspect the resulting screenshots with `read_file`.
4. Evolution & Selection Decision:
   - If Gen-2 exposes a difference between C1 and C2 (one passes Gen-2 and the other fails, or one has cleaner exact geometry/state): set `evolved=true`, `generation=2`, `reason="differential_refinement"`, pick the winning `targetCandidate`, and set `needsRepairTurn=false` if it passed all Gen-2 checks (or `true` if it still has a minor Gen-2 failure).
   - If BOTH candidates fail ANY new Gen-2 adversarial check (Pass-Then-Probe caught a real residual bug!): set `evolved=true`, `generation=2`, `reason="pass_then_probe"`, `needsRepairTurn=true`, pick the closer `targetCandidate`, set `gen2VerifierScript="{v_dir_str}/verify_gen2.mjs"`, and put exact pixel/DOM/state counterexample numbers into `gen2Feedback`.
   - ONLY set `evolved=false, generation=1, reason="none"` if BOTH candidates pass EVERY SINGLE new Gen-2 adversarial stress check with identical clean geometry and zero residual violations.
5. You MUST end by calling `finish` with valid JSON.
"""
    refiner = await agent(refiner_prompt, schema=RSI_REFINER_SCHEMA, role=f"Picidae RSI Refiner: {t['id']}", model="inherit")

    selected_cid = refiner["targetCandidate"]
    selected_ws = ws_c1 if selected_cid == "c1" else ws_c2
    repair_res = None

    # Optional Gen-2 RSI Repair Turn if Pass-Then-Probe or Differential found a residual bug
    if refiner["evolved"] and refiner["needsRepairTurn"] and refiner["gen2VerifierScript"]:
        repair_shots = str(v_dir / f"{selected_cid}-gen2-shots")
        repair_prompt = f"""[Picidae RSI Gen-2 Repair] Task: {t['id']}
Workspace: {selected_ws}
Evolved Gen-2 Verifier Script (IMMUTABLE — DO NOT EDIT): {refiner['gen2VerifierScript']}
{task_env_hint(t)}
Issue / Instruction:
{t['instruction']}

Gen-2 RSI Verifier Feedback (Residual Violation Discovered):
{refiner['gen2Feedback']}

RULES:
1. Fix the residual violation inside `{selected_ws}` WITHOUT breaking any Gen-1 behavior and WITHOUT editing `{refiner['gen2VerifierScript']}`.
2. Re-run `node "{refiner['gen2VerifierScript']}" "{selected_ws}" "{repair_shots}"` to verify Gen-2 passes.
3. Clean up any temporary files inside `{selected_ws}` before calling `finish`.
"""
        repair_res = await agent(
            repair_prompt,
            schema=RSI_CANDIDATE_SCHEMA,
            role=f"Picidae Gen-2 Repair: {t['id']}",
            model="inherit",
        )

    return {
        "selectedCandidate": selected_cid,
        "selectedWorkspace": selected_ws,
        "gen1": gen1,
        "c1": c1_res,
        "c2": c2_res,
        "refiner": refiner,
        "gen2Repair": repair_res,
    }


async def run_one_task(t):
    tid = t["id"]
    entry = results_state["tasks"].setdefault(tid, {"benchmark": t["benchmark"]})
    log(f"=== Starting task {tid} ({t['benchmark']}) ===")

    async def safe(arm_name, coro_fn):
        if arm_name in entry and entry[arm_name] and not entry[arm_name].get("error"):
            log(f"  [skip cached] {tid} / {arm_name}")
            return entry[arm_name]
        try:
            timeout_sec = 720 if arm_name == "picidae_rsi" else 420
            res = await asyncio.wait_for(coro_fn(), timeout=timeout_sec)
            entry[arm_name] = res
            save_state()
            return res
        except Exception as exc:
            err = {"error": str(exc) or type(exc).__name__, "trace": traceback.format_exc()[-1000:]}
            entry[arm_name] = err
            save_state()
            log(f"  [ERROR] {tid} / {arm_name}: {err['error']}")
            return err

    # Run all 3 arms strictly sequentially (1 active agent at a time)
    await safe("code_only", lambda: run_code_only(t))
    await safe("coupled_cua", lambda: run_coupled_cua(t))
    await safe("picidae_rsi", lambda: run_picidae_rsi(t))
    log(f"=== Finished task {tid} ===")
    return tid


phase(f"Running {len(tasks)} Pilot tasks sequentially (1 active agent at a time)")
for idx, task_item in enumerate(tasks, 1):
    phase(f"Task {idx}/{len(tasks)}: {task_item['id']}")
    await run_one_task(task_item)

save_state()
print(json.dumps({"completedTasks": len(tasks), "outFile": str(OUT_FILE)}, indent=2))
