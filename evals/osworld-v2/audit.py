"""Export final evidence to a blind auditor, then join independent labels locally."""
import argparse
import json
from pathlib import Path
import shutil
import uuid

from run_osworld_v2_30 import ARMS, save


def export(root):
    config = json.loads((root / "config.json").read_text(encoding="utf8"))
    mapping = root / "audit-map.json"
    if not mapping.exists():
        save(mapping, {uuid.uuid4().hex: [t, arm] for t in config["tasks"] for arm in ARMS})
    blind = root / "blind-audit"
    blind.mkdir(exist_ok=True)
    for key, (task, arm) in sorted(json.loads(mapping.read_text(encoding="utf8")).items()):
        base = root / task / arm
        if not (base / "result.json").exists():
            continue
        result = json.loads((base / "result.json").read_text(encoding="utf8"))
        snapshot = base / result["attempt"] / "snapshot"
        if result["status"] != "graded" or not (snapshot / "evidence.json").exists():
            continue
        target = blind / key
        if target.exists():
            continue
        shutil.copytree(snapshot, target)
        trajectory = snapshot.parent / "trajectory"
        if trajectory.is_dir():
            shutil.copytree(trajectory, target / "trajectory")
        save(target / "intent.json", {"intent": result["intent"], "attempt": result["attempt"]})
        save(target / "audit.json", {"verdict": None, "reviewer": "", "evidence": "", "labels": {}})


def summarize(root):
    rows = []
    for key, (task, arm) in json.loads((root / "audit-map.json").read_text(encoding="utf8")).items():
        index = root / task / arm / "result.json"
        result = json.loads(index.read_text(encoding="utf8")) if index.exists() else {}
        label = root / "blind-audit" / key / "audit.json"
        audit = json.loads(label.read_text(encoding="utf8")) if label.exists() else {}
        if audit.get("verdict") is not None:
            if audit["verdict"] not in ("PASS", "FAIL", "UNKNOWN") or not (
                    audit["reviewer"].strip() and audit["evidence"].strip()):
                raise ValueError(f"Incomplete audit {key}")
        rows.append(dict(task=task, arm=arm, status=result.get("status", "missing"),
                         official_score=result.get("official_score"),
                         pregrade_verdict=result.get("pregrade", {}).get("verifier", {}).get("verdict"),
                         trajectory=result.get("pregrade", {}).get("trajectory"),
                         verifier=[v["verdict"] for v in result.get("verification", [])],
                         human_audit=audit if audit.get("verdict") else None))
    save(root / "outcomes.json", rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    root = parser.parse_args().root
    export(root)
    summarize(root)
