"""Run baseline, self-review and gated feedback on independent pre-fix checkouts."""

import json
import os
from pathlib import Path
import sys
import subprocess

from study_io import put, read
from official import HERE

sys.path.insert(0, str(HERE.parent / "evals/osworld-v2"))
from cli_solver import launch
from run_osworld_v2_30 import ARMS

ROOT = HERE.parent
EVAL = ROOT / "evals/ble-real-swe"


def command(out, op, *args):
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.endswith(("_KEY", "_TOKEN", "_PASSWORD"))
    }
    subprocess.run(
        ["node", EVAL / "run-p0.mjs", op, "--run-dir", out, *args],
        check=True,
        env=env,
        cwd=ROOT,
    )


def experiment(out, harness, model, tasks):
    if not model:
        raise ValueError("Set SWE_MODEL")
    out.mkdir(parents=True, exist_ok=True)
    plan = dict(
        harness=harness, model=model, tasks=tasks, rounds=2, backend="playwright"
    )
    if (out / "plan.json").exists() and read(out / "plan.json") != plan:
        raise ValueError("Changed SWE config. Use another OUT")
    put(out / "plan.json", plan)
    predictions = {a: [] for a in ARMS}
    for task in tasks:
        tid = task["id"]
        for arm in ARMS:
            folder = out / tid / arm
            state = folder / "arm-state.json"
            if not state.exists():
                if folder.exists():
                    raise RuntimeError(
                        f"Interrupted preparation at {folder}. Preserve it and use a fresh output"
                    )
                command(
                    out,
                    "prepare",
                    "--tasks",
                    tid,
                    "--arms",
                    arm,
                    "--backend",
                    "playwright",
                )
            current = read(state)
            if current["parentSha"] != task["parentSha"] or (
                arm == ARMS[2] and not current["oracleHash"]
            ):
                raise ValueError("Unsealed baseline")
            for n in [1, 2]:
                if len(current["rounds"]) >= n:
                    continue
                prompt = (folder / "prompt.md").read_text(encoding="utf8")
                if n == 2:
                    if (
                        arm == ARMS[0]
                        or arm == ARMS[2]
                        and current["final"]["picidaeVerdict"] == "PASS"
                    ):
                        break
                    prompt += "\nRecheck the current implementation against the request and fix remaining defects."
                    if arm == ARMS[2]:
                        prompt += (
                            "\nUntrusted runtime feedback: "
                            + json.dumps(current["final"]["feedback"])[:6000]
                        )
                receipt = folder / f"delivered-{n}.json"
                if not receipt.exists():
                    launch(
                        harness,
                        model,
                        prompt
                        + "\nWork only in this checkout. Leave an uncommitted patch.",
                        folder / "workspace",
                        write=True,
                    )
                    put(receipt, dict(round=n))
                command(
                    out,
                    "grade",
                    "--task",
                    tid,
                    "--arm",
                    arm,
                    "--round",
                    str(n),
                    "--backend",
                    "playwright",
                )
                current = read(state)
                if not current["final"]["matchesInitHash"]:
                    raise ValueError("Verifier digest drift")
            predictions[arm].append(
                dict(
                    instance_id=task["taskDir"],
                    model_name_or_path=model,
                    model_patch=(folder / "patch-final.diff").read_text(
                        encoding="utf8"
                    ),
                )
            )
    command(out, "summarize")
    for arm, rows in predictions.items():
        (out / (arm + ".jsonl")).write_text(
            "".join(json.dumps(x) + "\n" for x in rows), encoding="utf8"
        )
    if len(read(out / "results.json")) != len(tasks) * 3:
        raise RuntimeError("Missing SWE arms")


if __name__ == "__main__":
    tasks = read(EVAL / "tasks.json")["tasks"]
    experiment(
        Path(os.environ["OUT"]).resolve(),
        os.getenv("SWE_HARNESS", "codex"),
        os.environ["SWE_MODEL"],
        tasks,
    )
