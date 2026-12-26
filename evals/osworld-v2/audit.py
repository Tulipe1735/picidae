"""Join benchmark-declared candidate verdicts after grading."""
import argparse
import json
from pathlib import Path

from run_osworld_v2_30 import ARMS, save


def summarize(root, references=()):
    tasks = json.loads((root / "config.json").read_text(encoding="utf8"))["tasks"]
    truth = {}
    for ref in references:
        key = ref["task"], ref["arm"], ref["attempt"]
        if not key[2] or key in truth or ref["ground_truth"] not in ("PASS", "FAIL"):
            raise ValueError(f"Invalid or duplicate benchmark verdict for {key}")
        truth[key] = ref["ground_truth"]
    rows = []
    for task in tasks:
        for arm in ARMS:
            index = root / task / arm / "result.json"
            result = json.loads(index.read_text(encoding="utf8")) if index.exists() else {}
            attempt = result.get("attempt")
            detail = result.get("official_detail")
            declared = detail.get("ground_truth") if isinstance(detail, dict) else None
            verdict = truth.pop((task, arm, attempt), None)
            if declared in ("PASS", "FAIL"):
                if verdict and verdict != declared:
                    raise ValueError(f"Conflicting benchmark verdicts for {task}/{arm}")
                verdict = declared
            rows.append(dict(task=task, arm=arm, attempt=attempt, status=result.get("status", "missing"),
                             ground_truth=verdict, official_score=result.get("official_score"),
                             pregrade_verdict=result.get("pregrade", {}).get("verifier", {}).get("verdict"),
                             trajectory=result.get("pregrade", {}).get("trajectory"),
                             verifier=[v["verdict"] for v in result.get("verification", [])]))
    if truth:
        raise ValueError(f"Unmatched benchmark references: {list(truth)}")
    save(root / "outcomes.json", rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--ground-truth", type=Path)
    args = parser.parse_args()
    summarize(args.root, json.loads(args.ground_truth.read_text(encoding="utf8")) if args.ground_truth else [])
