"""Post-run analysis. Read immutable collection attempts, write only to analysis/."""

from copy import deepcopy
import os
import csv
import shutil
import sys
import tempfile
from zipfile import ZipFile, ZIP_STORED
from pathlib import Path

from study import OUT
from study_io import read, put
from report import report
from run_osworld_v2_30 import ARMS, pregrade, QemuV2VM
from trajectory import audit_trace, judge_trace


def phases(src, row):
    parts = row.get("phases") or [row]
    for i, part in enumerate(parts, 1):
        rel = Path("phases") / str(i) if i < len(parts) else Path(".")
        yield src / rel, rel, part


def inventory(root, write=True, light=False):
    cfg = read(root / "config.json")
    rows = []
    for task in cfg["tasks"]:
        for arm in ARMS:
            base = root / task / arm
            index = base / "result.json"
            row = read(index) if index.exists() else {}
            attempt = row.get("attempt")
            missing = []
            if (
                not row.get("collection_complete")
                or row.get("arm") != arm
                or row.get("task_id") != task
            ):
                missing.append("collection")
            if attempt:
                src = base / attempt
                if cfg["retain"] and not light and not (src / "final.qcow2").is_file():
                    missing.append("final.qcow2")
                for folder, rel, part in phases(src, row):
                    for p in [
                        "initial/traj.jsonl",
                        "snapshot/evidence.json",
                        "snapshot/explore-0.png",
                        "R0.json",
                    ]:
                        if not (folder / p).is_file():
                            missing.append(str(rel / p))
            else:
                missing.append("attempt")
            rows.append(
                dict(
                    task=task,
                    arm=arm,
                    attempt=attempt,
                    missing=missing,
                    score=row.get("official_score"),
                )
            )
    if write:
        put(root / "collection.json", rows)
    failed = sum(bool(r["missing"]) for r in rows)
    print(root, len(rows) - failed, "/", len(rows), "collected")
    return failed


def analyze_attempt(base, target, cfg, mode):
    row = deepcopy(read(base / "result.json"))
    src = base / row["attempt"]
    dest = target / row["attempt"]
    target.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        with tempfile.TemporaryDirectory(dir=target) as tmp:
            stage = Path(tmp) / "job"
            for folder, rel, part in phases(src, row):
                job = stage / rel
                job.mkdir(parents=True, exist_ok=True)
                for name in ("initial", "correction"):
                    if (folder / name).exists():
                        shutil.copytree(folder / name, job / name)
                if mode != "analyze":
                    trace = audit_trace(job, part["intent"])
                    if trace["status"] != "RECORDED":
                        raise ValueError(f"Incomplete trajectory {folder}: {trace}")
                    if mode == "analyze-traces":
                        trace["audit"] = judge_trace(job, cfg)
                        if trace["audit"]["verdict"] == "ERROR":
                            raise RuntimeError(str(trace))
                    put(job / "trace.json", trace)
                    continue
                shutil.copytree(folder / "snapshot", job / "snapshot")
                vm = QemuV2VM(Path(cfg["image"]), ram_mb=cfg["ram_mb"])
                try:
                    vm.start(restore=src / "final.qcow2", checkpoint=part["checkpoint"])
                    pregrade(
                        vm,
                        job,
                        part["intent"],
                        dict(cfg, program_path=folder / "R0.json"),
                        part,
                    )
                finally:
                    vm.stop()
                audit = part["pregrade"]
                if (
                    audit["trajectory"]["status"] != "RECORDED"
                    or any(
                        a["verdict"] not in ("PASS", "FAIL", "UNKNOWN")
                        for a in [
                            audit["trajectory"]["audit"],
                            audit["verifier"],
                            audit["passive"],
                            audit["independent"],
                        ]
                    )
                    or not audit["verifier"].get("programHash")
                    or audit["verifier"]["programHash"]
                    != audit["passive"].get("programHash")
                ):
                    raise RuntimeError(f"Invalid audit at {folder}: {audit}")
                row["pregrade"] = audit
            if mode == "analyze":
                row["verification_complete"] = True
                put(stage / "result.json", row)
            stage.rename(dest)
    if mode == "analyze":
        put(target / "result.json", read(dest / "result.json"))


def pack(root):
    """Only the selected attempts. No disks, memory, desktop artifacts or model secrets."""
    archive = root.parent / (root.name + "-traces.zip")
    with ZipFile(
        archive.with_suffix(".partial"), "w", ZIP_STORED, allowZip64=True
    ) as z:

        def add(path):
            z.write(path, path.relative_to(root.parent))

        add(root.parent / "protocol.json")
        add(root / "config.json")
        for task in read(root / "config.json")["tasks"]:
            for arm in ARMS:
                base = root / task / arm
                add(base / "result.json")
                row = read(base / "result.json")
                for folder, _, _ in phases(base / row["attempt"], row):
                    for file in (
                        "R0.json",
                        "snapshot/evidence.json",
                        "snapshot/explore-0.png",
                    ):
                        add(folder / file)
                    for stage in ("initial", "correction"):
                        for path in (folder / stage).glob("*"):
                            if path.is_file() and (
                                path.name in ("traj.jsonl", "usage.json")
                                or path.suffix.lower() in (".jpg", ".jpeg", ".png")
                            ):
                                add(path)
    archive.with_suffix(".partial").replace(archive)
    print("Private trace bundle", archive)


def process(root, mode):
    if mode == "inventory":
        return inventory(root)
    cfg = read(root / "config.json")
    if mode == "analyze" and not cfg["retain"]:
        raise ValueError(
            "Full audit requires RETAIN=1 during collection. Use analyze-traces."
        )
    if (
        mode == "analyze"
        and Path(cfg["image"]).stat().st_mtime_ns != cfg["image_mtime"]
    ):
        raise ValueError("Original base disk changed")
    if inventory(root, False, mode != "analyze"):
        return 1
    if mode == "pack-traces":
        pack(root)
        return 0
    target = root.parent / "analysis"
    if mode != "analyze":
        target = target / mode
    target = target / root.name
    target.mkdir(parents=True, exist_ok=True)
    cfg.update(retain=False, program_dir=None, ablation=True, disposable=True)
    if mode != "extract-traces":
        cfg["endpoint"] = os.environ["PICIDAE_ENDPOINT"]
        cfg["audit_model"] = os.getenv("PICIDAE_AUDIT_MODEL") or cfg.get("audit_model")
    path = target / "config.json"
    if path.exists() and read(path) != cfg:
        raise ValueError("Changed analysis config: " + str(path))
    put(path, cfg)
    rows = []
    for task in cfg["tasks"]:
        for arm in ARMS:
            analyze_attempt(root / task / arm, target / task / arm, cfg, mode)
            if mode != "analyze":
                row = read(root / task / arm / "result.json")
                attempt = row["attempt"]
                for i, (job, _, _) in enumerate(
                    phases(target / task / arm / attempt, row), 1
                ):
                    t = read(job / "trace.json")
                    rows.append(
                        dict(
                            task=task,
                            arm=arm,
                            attempt=attempt,
                            phase=i,
                            steps=t["steps"],
                            signals=len(t["signals"]),
                            verdict=t.get("audit", {}).get("verdict"),
                        )
                    )
    if rows:
        with (target / "traces.csv").open("w", encoding="utf8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
    if mode == "analyze":
        gt = target / "references.json"
        return bool(report(target, gt if gt.exists() else None))
    return 0


if __name__ == "__main__":
    selection = os.getenv("PROFILES", "main")
    names = read(OUT / "protocol.json")["profiles"]
    selected = names if selection == "all" else selection.split(",")
    errors = []
    for name in selected:
        if name not in names or process(OUT / name, sys.argv[1]):
            errors.append(name)
    if errors:
        sys.exit("Incomplete profiles: " + ", ".join(errors))
