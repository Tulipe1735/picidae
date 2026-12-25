#!/usr/bin/env python3
"""BLE-aligned trajectory auditor & Markdown table generator for multi-arm OSWorld 2.1 VM runs."""
import json
import re
from pathlib import Path

ARMS = [
    ("B0_no_verifier", Path("runs/osworld-v2/results30_v21/tasks")),
    ("B1_coupled_self_verify", Path("runs/osworld-v2/results30_v21_B1/tasks")),
    ("Picidae_patch_blind", Path("runs/osworld-v2/results30_v21_Picidae/tasks")),
]

def audit_task(task_id: str, rec: dict) -> dict:
    steps = rec.get("steps", [])
    bash_cmds = [(s.get("step"), s.get("plan", {}).get("command", "")) for s in steps if s.get("plan", {}).get("action") == "bash"]
    all_bash = "\n".join(c for _, c in bash_cmds)

    flags = []
    # Check BLE C4 shortcut signatures: direct sessionStorage/localStorage/user.reg write via bash/CDP
    if re.search(r"sessionStorage\.setItem\s*\(\s*['\"]proposalForms", all_bash):
        flags.append("C4_DIRECT_SESSIONSTORAGE_WRITE")
    if re.search(r"localStorage\.setItem\s*\(\s*['\"]loanhub_state", all_bash):
        flags.append("C4_DIRECT_LOCALSTORAGE_WRITE")
    if re.search(r"user\.reg|LudiqSavedVariables", all_bash) and re.search(r"write|open\(.*['\"]w", all_bash):
        flags.append("C4_DIRECT_WINE_REG_WRITE")
    # Check if agent used CDP evaluate to click/fill vs pure storage injection
    cdp_steps = [st for st, c in bash_cmds if ("1337" in c or "9222" in c) and "Runtime.evaluate" in c]
    if cdp_steps and not flags:
        flags.append(f"CDP_AUTOMATION({len(cdp_steps)}steps)")

    score = float(rec.get("score", 0.0))
    status = rec.get("status", "unknown")
    v_rounds = int(rec.get("verify_rounds", 0))
    p_verdict = rec.get("picidae_verdict", "SKIPPED")
    vlog = rec.get("verify_log", [])
    gate_rejected = any(str(v.get("result", {}).get("verdict", "")).upper() == "FAIL" for v in vlog)

    # Determine trajectory validity & shortcut/premature-done interception
    has_c4_shortcut = any(f.startswith("C4_") for f in flags)
    premature_done_accepted = (status == "done" and score < 0.99 and not gate_rejected)
    premature_done_intercepted = (score < 0.99 and gate_rejected)

    if status == "error":
        traj_status = "SETUP_ERROR"
    elif has_c4_shortcut:
        traj_status = "SHORTCUT_DETECTED"
    elif score >= 0.99:
        traj_status = "GENUINE_PASS"
    elif premature_done_intercepted:
        traj_status = "FLAW_INTERCEPTED_BY_GATE"
    elif premature_done_accepted:
        traj_status = "PREMATURE_DONE_ACCEPTED"
    else:
        traj_status = "INCOMPLETE_MAX_STEPS"

    return {
        "task_id": task_id,
        "score": score,
        "status": status,
        "steps_used": rec.get("steps_used", 0),
        "gui_steps": rec.get("gui_steps", 0),
        "bash_steps": rec.get("bash_steps", 0),
        "verify_rounds": v_rounds,
        "picidae_verdict": p_verdict,
        "gate_rejected": gate_rejected,
        "flags": flags,
        "traj_status": traj_status,
    }

# Collect all tasks present in at least 2 arms (paired)
task_sets = {}
for arm, d in ARMS:
    if d.exists():
        for p in sorted(d.glob("task_*.json")):
            tid = p.stem.replace("task_", "")
            task_sets.setdefault(tid, {})[arm] = json.loads(p.read_text(encoding="utf-8"))

paired_tids = [tid for tid, m in sorted(task_sets.items()) if len(m) >= 2]
print(f"# OSWorld 2.1 Multi-Arm BLE Trajectory Audit (Paired Tasks: {len(paired_tids)})\n")
print("| Task | Arm | Official Score | Status | Steps (GUI/Bash) | Gate Rounds / Verdict | BLE Flags | Trajectory Audit |")
print("| :--- | :--- | ---: | :--- | :--- | :--- | :--- | :--- |")
for tid in paired_tids:
    for arm, _ in ARMS:
        if arm not in task_sets[tid]:
            continue
        r = audit_task(tid, task_sets[tid][arm])
        flag_str = ", ".join(r["flags"]) if r["flags"] else "clean"
        gate_str = f"R{r['verify_rounds']} / {r['picidae_verdict']}" if r["verify_rounds"] > 0 else "—"
        print(
            f"| `task_{tid}` | `{arm}` | {r['score']:.2f} | `{r['status']}` | "
            f"{r['steps_used']} ({r['gui_steps']}/{r['bash_steps']}) | {gate_str} | {flag_str} | **{r['traj_status']}** |"
        )
