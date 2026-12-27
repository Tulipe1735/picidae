"""Freeze the complete experiment matrix before any model calls, then run one profile at a time."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from official import HERE, WORLD, ASSETS, LOCK, verify
from study_io import put, read

sys.path.insert(0, str(HERE.parent / "evals/osworld-v2"))
from cli_solver import command

ROOT = HERE.parent
EVAL = ROOT / "evals/osworld-v2"
OUT = Path(os.getenv("STUDY_OUT", "runs/study")).resolve()
SUBSET = Path(os.getenv("STUDY_SUBSET", HERE / "flawed.json")).resolve()


def profiles():
    primary = os.getenv("PICIDAE_MODEL")
    verifier = os.getenv("PICIDAE_VERIFIER_MODEL") or primary
    alternate = os.getenv("SECOND_MODEL")
    return {
        name: dict(solver=model, verifier=judge, harness=harness, feedback=feedback)
        for name, model, judge, harness, feedback in [
            ("main", primary, verifier, "api", "full"),
            ("verdict", primary, verifier, "api", "verdict"),
            ("holdout", primary, verifier, "api", "full"),
            ("solver2", alternate, verifier, "api", "full"),
            ("verifier2", primary, alternate, "api", "full"),
            *[
                (name, os.getenv(name.upper() + "_MODEL"), verifier, name, "full")
                for name in ("codex", "kimi", "minimax")
            ],
        ]
    }


def plan():
    tasks = read(SUBSET)["tasks"]
    if (
        not tasks
        or len(tasks) != len(set(tasks))
        or any(not isinstance(t, str) or len(t) != 3 or not t.isdigit() for t in tasks)
    ):
        raise ValueError("Invalid study tasks")
    rows = profiles()
    return dict(
        tasks=tasks,
        profiles=rows,
        revision=LOCK["revision"],
        steps=int(os.getenv("STEPS", "60")),
        split={"main": "dev", "holdout": "holdout", "solver2": "transfer"},
        planned_candidates=len(tasks) * len(rows) * 3,
        code=subprocess.check_output(
            ["git", "rev-parse", "HEAD"], text=True, cwd=ROOT
        ).strip(),
    )


def freeze():
    protocol = plan()
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "protocol.json"
    if path.exists() and read(path) != protocol:
        raise ValueError("Study configuration changed. Choose a new STUDY_OUT")
    put(path, protocol)
    return protocol


def compile_programs(protocol):
    sys.path.insert(0, str(WORLD))
    from task_loader import load_task_from_file

    os.environ.update(
        OSWORLD_BENCHMARK_RELEASE="osworld-v2.1", OSWORLD_FILE_BASE_URL=str(ASSETS)
    )
    programs = OUT / "programs"
    programs.mkdir(exist_ok=True)
    for task in protocol["tasks"]:
        example = load_task_from_file(
            str(WORLD / f"evaluation_examples/task_class/task_{task}.py")
        )
        phases = getattr(example, "get_phases", lambda: [])()
        for i, p in enumerate(phases or [None], 1):
            key = f"{task}-phase{i}" if p else task
            intent = p["instruction"] if p else example.instruction
            src = programs / (key + ".intent.json")
            target = programs / (key + ".json")
            if target.exists():
                if read(target)["intent"] != intent.strip():
                    raise ValueError("Changed intent: " + task)
                continue
            put(src, dict(intent=intent))
            subprocess.run(
                ["node", EVAL / "program.mjs", "compile", src, target],
                check=True,
                env=dict(
                    os.environ, PICIDAE_MODEL=protocol["profiles"]["main"]["verifier"]
                ),
            )
    return programs


def services(tasks):
    required = {}
    for task in tasks:
        text = (WORLD / f"evaluation_examples/task_class/task_{task}.py").read_text(
            encoding="utf8"
        )
        for marker, keys in [
            ("controllers.website", ["WEBSITE_HOST_SUFFIX"]),
            ("controllers.gitlab", ["GITLAB_URL", "GITLAB_PRIVATE_TOKEN"]),
            (
                "evaluators.model_client",
                ["OSWORLD_EVAL_MODEL_NAME", "OSWORLD_EVAL_MODEL_PROVIDER"],
            ),
        ]:
            if marker in text:
                for key in keys:
                    required.setdefault(key, []).append(task)
    missing = [
        k + " (" + ",".join(v) + ")" for k, v in required.items() if not os.getenv(k)
    ]
    if missing:
        raise ValueError("Missing OSWorld settings for tasks: " + " / ".join(missing))


def online(selection, check_only=False):
    protocol = plan()
    names = list(protocol["profiles"]) if selection == "all" else selection.split(",")
    for name in names:
        cfg = protocol["profiles"][name]
        if (
            not cfg["solver"]
            or not cfg["verifier"]
            or not protocol["profiles"]["main"]["verifier"]
        ):
            raise ValueError("Missing model for " + name)
        if cfg["harness"] != "api":
            cli = command(cfg["harness"], cfg["solver"], "check", OUT)[0]
            if not shutil.which(cli):
                raise ValueError("Missing CLI: " + cli)
    from urllib.parse import urlsplit

    url = urlsplit(os.getenv("PICIDAE_ENDPOINT", ""))
    if (
        not url.hostname
        or url.username is not None
        or url.query
        or url.fragment
        or not (
            url.scheme == "https"
            or url.scheme == "http"
            and url.hostname in ("localhost", "127.0.0.1", "::1")
        )
    ):
        raise ValueError(
            "Set PICIDAE_ENDPOINT to HTTPS or loopback HTTP without credentials"
        )
    services(protocol["tasks"])
    subprocess.run(["bash", HERE / "run.sh", "doctor"], check=True)
    subprocess.run(["bash", HERE / "setup.sh", "verify"], check=True)
    if not set(protocol["tasks"]) <= set(read(HERE / "with-047.json")["tasks"]):
        verify()
    if check_only:
        print("Local study checks passed. External services and logins not exercised.")
        return
    programs = compile_programs(freeze())
    failed = []
    for name in names:
        cfg = protocol["profiles"][name]
        folder = OUT / name
        env = dict(
            os.environ,
            OUT=str(folder),
            SUBSET=str(SUBSET),
            HARNESS=cfg["harness"],
            FEEDBACK=cfg["feedback"],
            PICIDAE_MODEL=cfg["solver"],
            PICIDAE_VERIFIER_MODEL=cfg["verifier"],
            PICIDAE_AUDIT_MODEL=os.getenv("PICIDAE_AUDIT_MODEL")
            or protocol["profiles"]["main"]["verifier"],
            PROGRAMS=str(programs),
            ABLATION="1",
            DEFER="1",
        )
        env.pop("LIMIT", None)
        op = "resume" if (folder / "config.json").exists() else "rq1"
        status = subprocess.run(["bash", HERE / "run.sh", op], env=env).returncode
        if not (folder / "config.json").exists():
            raise RuntimeError("Runner failed before initialization: " + name)
        from analyze import inventory

        if inventory(folder) or status:
            failed.append(name)
    if failed:
        raise SystemExit("Incomplete profiles: " + ", ".join(failed))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "plan":
        print(json.dumps(plan(), indent=2))
    elif mode in ("online", "check"):
        online(os.getenv("PROFILES", "main"), mode == "check")
    else:
        raise ValueError(mode)
