"""Stage final diffs for the pinned upstream PatchReplayAgent. Modal invocation is explicit."""

import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import shutil
from study import OUT, ROOT
from study_io import put, read
from run_osworld_v2_30 import ARMS


def stage(out, manifest, arm):
    src = out / "replay-input" / arm
    for task in manifest["tasks"]:
        instance = task["taskDir"]
        folder = src / instance
        (folder / "agent").mkdir(parents=True, exist_ok=True)
        patch = out / task["id"] / arm / "patch-final.diff"
        data = patch.read_bytes()
        copy = folder / "agent/model.patch"
        if copy.exists() and copy.read_bytes() != data:
            raise ValueError("Changed source patch; use new STUDY_OUT")
        copy.write_bytes(data)
        put(
            folder / "result.json",
            dict(task_name=instance, sha256=hashlib.sha256(data).hexdigest()),
        )
    return src


def replay(out, manifest):
    checkout = ROOT / "runs/swe-upstream-v2"
    rev = manifest["sweBenchProCommit"]
    if not checkout.exists():
        subprocess.run(
            [
                "git",
                "clone",
                "--filter=blob:none",
                "--no-checkout",
                "https://github.com/" + manifest["sweBenchProRepo"] + ".git",
                checkout,
            ],
            check=True,
        )
        subprocess.run(
            ["git", "-C", checkout, "sparse-checkout", "init", "--cone"], check=True
        )
        paths = ["v2/tooling"] + ["v2/tasks/" + t["taskDir"] for t in manifest["tasks"]]
        subprocess.run(
            ["git", "-C", checkout, "sparse-checkout", "set", *paths], check=True
        )
        subprocess.run(["git", "-C", checkout, "checkout", "--detach", rev], check=True)
    if (
        subprocess.check_output(
            ["git", "-C", checkout, "rev-parse", "HEAD"], text=True
        ).strip()
        != rev
    ):
        raise ValueError("Unexpected upstream checkout")
    if not shutil.which("harbor"):
        raise RuntimeError("Install Harbor with Modal support")
    rows = []
    for arm in ARMS:
        src = stage(out, manifest, arm)
        job = "regrade-" + arm
        folder = out / "jobs" / job
        if not (folder / "result.json").exists():
            args = [
                "harbor",
                "run",
                "-p",
                str(checkout / "v2/tasks"),
                "-e",
                "modal",
                "-n",
                "2",
                "-a",
                "patch_replay:PatchReplayAgent",
                "-m",
                "replay",
                "--ak",
                "source_job=" + str(src),
                "--job-name",
                job,
            ]
            for t in manifest["tasks"]:
                args.extend(["-i", t["taskDir"]])
            subprocess.run(
                args,
                env=dict(os.environ, PYTHONPATH=str(checkout / "v2/tooling")),
                cwd=out,
                check=True,
            )
        found = {}
        for p in folder.glob("*/result.json"):
            trial = read(p)
            instance = Path(trial["task_name"]).name
            receipt = read(p.parent / "agent/replay.json")
            if instance in found or trial.get("exception_info"):
                raise ValueError("Duplicate or failed trial: " + instance)
            if (src / instance / "agent/model.patch").stat().st_size and receipt.get(
                "apply_rc"
            ) != 0:
                raise ValueError("Patch not applied: " + instance)
            reward = trial["verifier_result"]["rewards"]["reward"]
            found[instance] = reward
        for task in manifest["tasks"]:
            rows.append(dict(task=task["id"], arm=arm, reward=found[task["taskDir"]]))
    put(out / "official.json", rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--modal", action="store_true")
    args = parser.parse_args()
    manifest = read(ROOT / "evals/ble-real-swe/tasks.json")
    for arm in ARMS:
        stage(OUT / "swe", manifest, arm)
    if args.modal:
        replay(OUT / "swe", manifest)
