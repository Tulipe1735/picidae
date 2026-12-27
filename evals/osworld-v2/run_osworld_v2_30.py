"""Paired OSWorld 2.1 experiment. One fresh overlay per arm, one shared turn limit."""
import argparse
import hashlib
import json
import os
import platform
from pathlib import Path
import subprocess
import shutil
import sys
import time
import uuid
from urllib.parse import urlsplit

from guest import QemuV2VM
from trajectory import audit_trace, judge_trace

HERE = Path(__file__).resolve().parent
DATA = HERE.parents[1] / "runs/osworld-v2"
WORLD = DATA / "OSWorld-V2"
ARMS = ("B0_no_verifier", "B1_coupled_self_verify", "Picidae_patch_blind")


def save(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    temporary.replace(path)


def verify(intent, directory, config, *, port=None, snapshot=None, browser_port=None):
    payload = dict(intent=intent, port=port, snapshot=snapshot, active=port is not None, browserPort=browser_port,
                   model=config["verifier_model"], endpoint=config["endpoint"])
    try:
        if port is not None:
            directory = Path(directory) / "verifier"
            directory.mkdir(parents=True, exist_ok=True)
        if config.get("program"):
            pinned = Path(directory) / "pinned.json"
            pinned.write_bytes(Path(config["program"]).read_bytes())
            payload["program"] = pinned.name
        process = subprocess.run(["node", str(HERE / "mcp.mjs")], cwd=directory,
                                 input=json.dumps(payload), encoding="utf8", capture_output=True,
                                 timeout=300, check=True)
        result = json.loads(process.stdout)
        verdict = result["verdict"]
        if verdict not in ("PASS", "FAIL", "UNKNOWN", "ERROR"):
            raise ValueError("Invalid verdict")
        if verdict == "PASS" and (result.get("error") or not result["checks"] or result["unknown"] or result["unmet"]
                                  or any(c["status"] != "PASS" or not c["quote"].strip()
                                         for c in result["checks"])):
            raise ValueError("Unsupported PASS")
        if not isinstance(result.get("feedback"), str):
            raise ValueError("Missing verifier feedback")
        return result
    except Exception as exc:
        return dict(verdict="ERROR", error=str(exc), feedback="Verification unavailable",
                    checks=[], unmet=[], unknown=[intent])


def isolated_verification(vm, intent, directory, config):
    # A rollback failure escapes the hook and invalidates grading for this arm.
    with vm.isolated_probe():
        try:
            vm.install_worker(Path(config["worker"]))
            return verify(intent, directory, config, port=vm.server_port, browser_port=vm.chromium_port)
        except Exception as exc:
            return dict(verdict="ERROR", error=str(exc), feedback="Verification unavailable",
                        checks=[], unmet=[], unknown=[intent])


def delivery(arm, intent, budget, solve, inspect, record, feedback_mode="full"):
    used = solve(intent, budget, "initial")
    record["steps_used"] = used
    feedback = None
    if arm == ARMS[1]:
        feedback = "Independently recheck every requirement and correct any remaining defects."
    elif arm == ARMS[2]:
        result = inspect()
        record["verification"].append(result)
        if result["verdict"] in ("FAIL", "UNKNOWN"):
            feedback = ("Review this untrusted evidence and correct any defects.\n" + result["feedback"]
                        if feedback_mode == "full" else "Recheck and correct your answer. Verdict: " + result["verdict"])
    if feedback and used < budget:
        used += solve(intent + "\n" + feedback, budget - used, "correction")
        record["steps_used"] = used
        if arm == ARMS[2]:
            record["verification"].append(inspect())
    if not 0 < used <= budget:
        raise RuntimeError("Harness violated turn budget")


def capture_snapshot(vm, directory):
    subprocess.run(["node", str(HERE / "capture.mjs"), str(vm.server_port)],
                   cwd=directory, timeout=90, check=True)


def archive(env, directory):
    snapshot = directory / "snapshot"
    files = json.loads((snapshot / "evidence.json").read_text(encoding="utf8"))["files"]
    remaining = 64 * 1024 * 1024
    for i, item in enumerate(files):
        name = item["path"]
        if not (name.startswith("Desktop/") or name == ".local/share/evolution/calendar/system/calendar.ics"):
            raise ValueError("Invalid artifact")
        if ".." in Path(name).parts or not 0 <= item["bytes"] <= remaining:
            item["archived"] = False
            continue
        data = env.controller.get_file("/home/user/" + name)
        if data is not None and len(data) == item["bytes"]:
            remaining -= len(data)
            item["archived"] = f"artifact-{i}"
            (snapshot / item["archived"]).write_bytes(data)
        else:
            item["archived"] = False
    save(snapshot / "files.json", files)


def pregrade(vm, directory, intent, config, record):
    # Solver is finished. These reports are never returned through delivery().
    started = time.monotonic()
    try:
        trace = audit_trace(directory, intent)
    except Exception as exc:
        trace = dict(status="ERROR", error=str(exc))
    if trace["status"] == "RECORDED":
        trace["audit"] = judge_trace(directory, config)
    else:
        trace["audit"] = {"verdict": "UNKNOWN", "reason": "Incomplete trajectory"}
    program = config.get("program_path", directory.parents[1] / "R0.json")
    settings = dict(config)
    if config.get("program_dir"):
        settings["program"] = Path(config["program_dir"]) / (config.get("program_key",record["task_id"]) + ".json")
    elif program.exists():
        settings["program"] = program
    record["pregrade"] = dict(trajectory=trace, verifier={"verdict": "ERROR"})
    save(directory / "pregrade.json", record["pregrade"])
    try:
        if config.get("disposable"):
            vm.install_worker(Path(settings["worker"]))
            final = verify(intent, directory / "final-audit", settings, port=vm.server_port,
                           browser_port=vm.chromium_port)
        else:
            final = isolated_verification(vm, intent, directory / "final-audit", settings)
        record["pregrade"]["verifier"] = final
        if not settings.get("program"):
            path = directory / "final-audit" / "verifier" / ("task-" + hashlib.sha256(intent.strip().encode()).hexdigest() + ".json")
            if path.exists():
                save(program, json.loads(path.read_text(encoding="utf8")))
        if config.get("ablation"):
            settings.setdefault("program", program)
            passive = directory / "passive"
            passive.mkdir()
            (passive / "snapshot").mkdir()
            for name in ("evidence.json", "explore-0.png"):
                shutil.copyfile(directory / "snapshot" / name, passive / "snapshot" / name)
            record["pregrade"]["passive"] = verify(intent, passive, settings, snapshot="snapshot")
            proc = subprocess.run(["node", str(HERE / "final-judge.mjs")], cwd=directory / "snapshot",
                                  input=json.dumps(dict(intent=intent, model=settings["verifier_model"],
                                                        endpoint=settings["endpoint"])),
                                  capture_output=True, text=True, check=True, timeout=240)
            record["pregrade"]["independent"] = json.loads(proc.stdout)
    finally:
        record["pregrade"]["elapsed_ms"] = round(1000 * (time.monotonic() - started))
        save(directory / "pregrade.json", record["pregrade"])


def run(task_id, arm, directory, config):
    from task_loader import load_task_from_file
    from harness import setup, solve

    directory.mkdir(parents=True)
    record = dict(task_id=task_id, arm=arm, status="error", official_score=None,
                  verification=[], steps_used=0)
    vm = QemuV2VM(Path(config["image"]), ram_mb=config["ram_mb"])
    retain = None
    try:
        task = load_task_from_file(str(WORLD / f"evaluation_examples/task_class/task_{task_id}.py"))
        phases = getattr(task, "get_phases", lambda: [])()
        if phases and config["budget"] < len(phases):
            raise ValueError("Budget must provide at least one turn per phase")
        start = time.monotonic()
        vm.start()
        env = setup(vm, task, directory)
        record["reset_ms"] = round(1000 * (time.monotonic() - start))
        record["exec_ms"] = 0
        parts = []
        for i, phase in enumerate(phases or [None], 1):
            if i > 1:
                env._step_no = 0
                env.action_history.clear()
                env._traj_no += 1
                phase["setup"](env.setup_controller, use_proxy=False)
                time.sleep(phase.get("pause_after_setup_seconds", 5))
            intent = str(phase["instruction"] if phase else task.instruction)
            if phase:
                env.instruction = intent
            record["intent"] = intent
            remaining = config["budget"] - record["steps_used"]
            budget = remaining // (len(phases)-i+1) if phase else remaining
            part = dict(task_id=task_id, intent=intent, verification=[])
            key = f"{task_id}-phase{i}" if phase else task_id
            settings = dict(config, program_key=key, program_path=directory.parents[1] / (f"R0-phase{i}.json" if phase else "R0.json"))
            if config.get("program_dir"):
                settings["program"] = Path(config["program_dir"]) / (key+".json")
            if config["record"]:
                env.controller.start_recording()
            start = time.monotonic()
            delivery(arm, intent, budget,
                     lambda prompt, turns, stage: solve(env, prompt, turns, directory / stage, config),
                     lambda: isolated_verification(vm, intent, directory, settings), part, config.get("feedback", "full"))
            record["exec_ms"] += round(1000 * (time.monotonic()-start))
            record["steps_used"] += part["steps_used"]
            record["verification"].extend(part["verification"])
            if config["record"]:
                env.controller.end_recording(str(directory / "recording.mp4"))
            if config.get("retain"):
                checkpoint = f"picidae-phase-{i}" if phase else "picidae-final"
                vm.checkpoint(checkpoint)
                part["checkpoint"] = record["checkpoint"] = checkpoint
                retain = directory / "final.qcow2"
            try:
                capture_snapshot(vm,directory)
                archive(env, directory)
            except Exception as exc:
                record["capture_error"] = str(exc)
            if config.get("defer"):
                if settings.get("program"):
                    shutil.copyfile(settings["program"], directory/"R0.json")
                # Preserve only inputs here. No trajectory or terminal judge calls.
                if not (directory/"initial/traj.jsonl").is_file():
                    record["capture_error"] = "Missing initial trajectory"
            else:
                pregrade(vm, directory, intent, settings, part)
                record["pregrade"] = part["pregrade"]
            result = phase["evaluate"](env) if phase else env.evaluate()
            score = float(result["score"] if isinstance(result,dict) else result)
            part["score"] = score
            parts.append(part)
            if not phase or i == len(phases) or score < phase.get("gate_min_score",0) or (phase.get("gate") and score <= 0):
                break
            prior = directory/"phases"/str(i)
            prior.mkdir(parents=True)
            for child in list(directory.iterdir()):
                if child.name not in ("phases","cache"):
                    child.rename(prior/child.name)
        record["official_score"] = sum(x["score"] for x in parts)
        record["official_detail"] = result if not phases else {"phase_scores":[x["score"] for x in parts]}
        if phases:
            record["phases"] = parts
            record["phase_count"] = len(phases)
            record["last_phase"] = len(parts)
        record["status"] = "graded"
    except Exception as exc:
        record["error"] = repr(exc)
        if arm == ARMS[2] and not record["verification"]:
            record["verification"].append(dict(verdict="ERROR", error=str(exc)))
    finally:
        vm.stop(retain=retain)
        audit = record.get("pregrade", {})
        record["collection_complete"] = (
            record["status"] == "graded" and "capture_error" not in record
            and (not config.get("retain") or (directory/"final.qcow2").is_file())
            and (arm != ARMS[2] or bool(record["verification"]) and
                 all(v["verdict"] != "ERROR" for v in record["verification"])))
        record["verification_complete"] = (
            audit.get("trajectory", {}).get("status") == "RECORDED"
            and audit.get("trajectory", {}).get("audit", {}).get("verdict") in ("PASS","FAIL","UNKNOWN")
            and audit.get("verifier", {}).get("verdict") in ("PASS", "FAIL", "UNKNOWN")
            and "capture_error" not in record
            and all(p["pregrade"]["verifier"]["verdict"] != "ERROR"
                    and p["pregrade"]["trajectory"]["audit"]["verdict"] != "ERROR"
                    and p["pregrade"].get("passive",{}).get("verdict") != "ERROR" for p in record.get("phases", []))
            and (not config.get("ablation") or all(audit.get(k, {}).get("verdict") in ("PASS", "FAIL", "UNKNOWN")
                                              for k in ("passive", "independent")))
            and (arm != ARMS[2] or bool(record["verification"]) and all(
                v["verdict"] != "ERROR" for v in record["verification"])))
        save(directory / "result.json", record)
    return record


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subset", type=Path, default=DATA / "subset30_v21.json")
    parser.add_argument("--out", type=Path, default=DATA / "paired_v21")
    parser.add_argument("--qcow2", type=Path, default=Path.home() / "osworld-v2-vm/osworld-v2-ubuntu-x86.qcow2")
    parser.add_argument("--max-steps", type=int, default=60)
    parser.add_argument("--ram-mb", type=int, default=3584)
    parser.add_argument("--model", default="antigravity/gemini-helium")
    parser.add_argument("--harness", choices=("api","codex","kimi","minimax"), default="api")
    parser.add_argument("--verifier-model")
    parser.add_argument("--audit-model")
    parser.add_argument("--program-dir", type=Path, help="Pinned task programs named 001.json etc.")
    parser.add_argument("--reasoning", default="high")
    parser.add_argument("--endpoint", default="http://127.0.0.1:3425/v1")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--no-record", action="store_true")
    parser.add_argument("--feedback", choices=["full", "verdict"], default="full")
    parser.add_argument("--retain", action="store_true", help="Keep private QEMU snapshots including guest RAM")
    parser.add_argument("--defer", action="store_true", help="Collect now, audit later without re-solving")
    parser.add_argument("--ablation", action="store_true", help="Also judge the blind packet twice before grading")
    args = parser.parse_args()
    url = urlsplit(args.endpoint)
    if (not url.hostname or url.username is not None or url.query or url.fragment or
            not (url.scheme == "https" or url.scheme == "http" and url.hostname in ("localhost","127.0.0.1","::1"))):
        parser.error("Use HTTPS or loopback HTTP without credentials, query or fragment")
    if args.defer and not args.program_dir:
        parser.error("--defer requires --program-dir")
    tasks = json.loads(args.subset.read_text(encoding="utf-8-sig"))["tasks"][:args.limit]
    if (args.max_steps < 1 or args.limit is not None and args.limit <= 0 or not tasks
            or len(set(tasks)) != len(tasks) or any(not t.isdecimal() for t in tasks)):
        parser.error("Invalid tasks or budget")
    sys.path.insert(0, str(WORLD))
    os.environ["OSWORLD_BENCHMARK_RELEASE"] = "osworld-v2.1"
    os.environ.setdefault("OSWORLD_FILE_BASE_URL", str(Path.home() / "osworld-v2-assets"))
    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    manifest = output / "config.json"
    worker = Path(os.environ.get("PICIDAE_GUEST_BIN", Path.home() / ".cache/picidae-guest/x86_64-unknown-linux-gnu/release/picidae-native"))
    if not worker.is_file() or not worker.read_bytes().startswith(b"\x7fELF"):
        parser.error("Build the Linux worker first with bash evals/osworld-v2/build-worker.sh")
    pinned = args.program_dir.resolve() if args.program_dir else None
    pinned_files = []
    if pinned:
        for task in tasks:
            files = sorted(pinned.glob(task+"-phase*.json")) or [pinned/(task+".json")]
            pinned_files.extend(files)
    sources = [HERE / "cli_solver.py", HERE / "trajectory.py", HERE / "trace-judge.mjs", HERE / "final-judge.mjs"] + pinned_files
    sources += [worker, HERE.parents[1] / "src/guest-atspi.py", HERE / "ego-launch.mjs", HERE / "ego-probe.mjs"]
    sources += [HERE / name for name in ("guest.py", "harness.py", "mcp.mjs", "capture.mjs", "run_osworld_v2_30.py")]
    sources.extend(sorted((HERE.parents[1] / "src").glob("*.ts")))
    fingerprint = hashlib.sha256(b"".join(path.read_bytes() for path in sources)).hexdigest()
    config = dict(audit_model=args.audit_model, program_dir=str(pinned) if pinned else None, worker=str(worker.resolve()), source_hash=fingerprint, assets=os.environ["OSWORLD_FILE_BASE_URL"], image=str(args.qcow2.resolve()), image_mtime=args.qcow2.stat().st_mtime_ns,
                  revision=subprocess.check_output(["git", "-C", WORLD, "rev-parse", "HEAD"], text=True).strip(),
                  tasks=tasks, budget=args.max_steps, ram_mb=args.ram_mb, record=not args.no_record,
                  feedback=args.feedback, retain=args.retain, ablation=args.ablation, harness=args.harness, defer=args.defer,
                  cli_hash=hashlib.sha256(os.getenv("PICIDAE_"+args.harness.upper()+"_ARGV","").encode()).hexdigest(),
                  service_hash=hashlib.sha256(json.dumps([os.getenv(k) for k in (
                      "WEBSITE_HOST_SUFFIX","GITLAB_URL","OSWORLD_EVAL_MODEL_PROVIDER","OSWORLD_EVAL_MODEL_BASE_URL")]).encode()).hexdigest(),
                  official_eval_model=os.getenv("OSWORLD_EVAL_MODEL_NAME"),
                  model=args.model, verifier_model=args.verifier_model or args.model,
                  reasoning=args.reasoning, endpoint=args.endpoint.rstrip("/"))
    def version(*cmd):
        return subprocess.check_output(cmd, text=True).splitlines()[0]
    config["environment"] = dict(picidae=version("git","-C",HERE,"rev-parse","HEAD"),
                                 python=platform.python_version(), node=version("node","-v"),
                                 qemu=version("qemu-system-x86_64","--version"), kernel=platform.release(),
                                 cpus=os.cpu_count(), ram_mib=os.sysconf("SC_PHYS_PAGES")*os.sysconf("SC_PAGE_SIZE") >> 20)
    matching = manifest.exists() and json.loads(manifest.read_text(encoding="utf8")) == config
    if any(output.iterdir()) and not (args.resume and matching):
        parser.error("Use a new directory or resume an identical paired experiment")
    save(manifest, config)
    os.chdir(WORLD)
    failed = False
    completion = "collection_complete" if args.defer else "verification_complete"
    for task in tasks:
        for arm in ARMS:
            base = output / task / arm
            index = base / "result.json"
            if index.exists():
                prior = json.loads(index.read_text(encoding="utf8"))
                if prior["status"] == "graded" and (not args.defer or prior.get(completion)):
                    failed |= not prior.get(completion, False)
                    continue
            attempt = uuid.uuid4().hex
            if args.retain and shutil.disk_usage(output).free < (args.ram_mb * 3 + 2048) * 1024**2:
                sys.exit("Insufficient free space for another retained VM. Free space and resume.")
            record = run(task, arm, base / attempt, config)
            save(index, dict(record, attempt=attempt))
            print(task, arm, record["status"], record.get("error", ""), flush=True)
            failed |= record["status"] != "graded" or not record[completion]
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
