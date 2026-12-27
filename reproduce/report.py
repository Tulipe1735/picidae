"""Produce a shareable, allowlisted OSWorld report without raw observations."""
import argparse
import csv
import hashlib
import json
import math
import os
import sys
from pathlib import Path
from statistics import mean
from zipfile import ZipFile, ZIP_DEFLATED

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"evals/osworld-v2"))
from audit import summarize
from run_osworld_v2_30 import ARMS, save

def read(path):
    return json.loads(path.read_text(encoding="utf8"))

def report(root, gt=None):
    config = read(root/"config.json")
    summarize(root, read(gt) if gt else [])
    rows, errors, table = [], [], []
    programs = {}
    judges = ["verifier", "trajectory"] + (["passive", "independent"] if config.get("ablation") else [])
    for item in read(root/"outcomes.json"):
        task, arm, attempt = item["task"], item["arm"], item["attempt"]
        base = root/task/arm
        result = read(base/"result.json") if attempt else {}
        folder = base/(attempt or "missing")
        score = item["official_score"]
        audit = result.get("pregrade", {})
        program_hash = audit.get("verifier",{}).get("programHash")
        key = task,result.get("last_phase")
        if program_hash and programs.setdefault(key,program_hash) != program_hash:
            raise ValueError(f"Inconsistent final programs for {task}")
        if config.get("ablation") and attempt and (not program_hash or
                audit.get("passive",{}).get("programHash") != program_hash):
            errors.append(f"{task}/{arm}: program mismatch or missing program")
        verdicts = {j: (audit.get(j, {}) if j != "trajectory" else audit.get(j, {}).get("audit", {})).get("verdict")
                    for j in judges}
        complete = (result.get("task_id") == task and result.get("arm") == arm and item["status"] == "graded"
                    and result.get("verification_complete") and 0 < result["steps_used"] <= config["budget"]
                    and isinstance(score, (float, int)) and math.isfinite(score)
                    and all(v in ("PASS","FAIL","UNKNOWN") for v in verdicts.values())
                    and all((folder/p).is_file() for p in ("result.json","pregrade.json","snapshot/evidence.json","snapshot/explore-0.png"))
                    and (not config.get("retain") or (folder/"final.qcow2").is_file()))
        if not complete:
            errors.append(f"{task}/{arm}")
        usage = [u for pattern in ("*/usage.json","phases/*/*/usage.json") for path in folder.glob(pattern) for u in read(path)]
        tokens = [u[k] for u in usage for k in ("prompt_tokens","completion_tokens")]
        costs = {j+"_requests":(audit.get(j,{}) if j!="trajectory" else audit.get(j,{}).get("audit",{}))
                 .get("usage",{}).get("requests") for j in judges}
        if result.get("phases"):
            for j in judges:
                values=[(p["pregrade"][j] if j!="trajectory" else p["pregrade"]["trajectory"]["audit"])["verdict"]
                        for p in result["phases"] if j in p["pregrade"]]
                verdicts[j]="FAIL" if "FAIL" in values else "PASS" if len(values)==result["phase_count"] and all(v=="PASS" for v in values) else "UNKNOWN"
        rows.append(dict(task=task, arm=arm, attempt=attempt, program_hash=program_hash, complete=bool(complete), score=score,
                         truth=item["ground_truth"], turns=result.get("steps_used"), exec_ms=result.get("exec_ms"),
                         solver_tokens=sum(tokens) if tokens and None not in tokens else None,
                         pregrade_ms=audit.get("elapsed_ms"), **costs, **verdicts))
    for arm in ARMS:
        group = [r for r in rows if r["arm"] == arm and r["complete"]]
        labeled = [r for r in group if r["truth"]]
        for judge in judges:
            decided = [r for r in labeled if r[judge] != "UNKNOWN"]
            negatives = [r for r in decided if r["truth"] == "FAIL"]
            positives = [r for r in decided if r["truth"] == "PASS"]
            table.append(dict(arm=arm, judge=judge, planned=len(config["tasks"]), complete=len(group),
                coverage=len(labeled)/len(group) if group else None,
                true_success=mean(r["truth"]=="PASS" for r in labeled) if labeled else None,
                false_pass_rate=mean(r[judge]=="PASS" for r in negatives) if negatives else None,
                false_fail_rate=mean(r[judge]=="FAIL" for r in positives) if positives else None,
                mean_score=mean(r["score"] for r in group) if group else None, labeled=len(labeled),
                unknown=len(labeled)-len(decided), passed_truth=sum(r["truth"]=="PASS" for r in labeled),
                false_pass=sum(r[judge]=="PASS" and r["truth"]=="FAIL" for r in decided),
                false_fail=sum(r[judge]=="FAIL" and r["truth"]=="PASS" for r in decided),
                accuracy_decided=mean(r[judge]==r["truth"] for r in decided) if decided else None))
    for filename, data in [("answers.csv",rows),("metrics.csv",table)]:
        with (root/filename).open("w",newline="",encoding="utf8") as f:
            writer = csv.DictWriter(f, fieldnames=list(data[0]))
            writer.writeheader()
            writer.writerows(data)
    manifest = {k: config.get(k) for k in ("revision","source_hash","tasks","budget","ram_mb","model",
                "verifier_model","audit_model","reasoning","feedback","ablation","retain","environment","harness","official_eval_model")}
    manifest["incomplete"] = errors
    manifest["truth_sha256"] = hashlib.sha256(gt.read_bytes()).hexdigest() if gt else None
    save(root/"manifest.json", manifest)
    print((root/"metrics.csv").read_text())
    if not any(r["truth"] for r in rows):
        print("No declared ground truth. Accuracy and true success are unavailable.")
    if errors:
        print("Incomplete:", *errors)
    return errors

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("mode", choices=["report","validate","export"])
    p.add_argument("root",type=Path)
    p.add_argument("--ground-truth",type=Path,default=os.getenv("GT") or None)
    args = p.parse_args()
    errors = report(args.root,args.ground_truth)
    if errors and args.mode != "report":
        sys.exit(1)
    if args.mode == "export":
        archive = args.root/"summary.zip"
        with ZipFile(archive,"w",ZIP_DEFLATED) as z:
            for name in ("manifest.json","metrics.csv","answers.csv"):
                z.write(args.root/name,name)
        print(archive, hashlib.sha256(archive.read_bytes()).hexdigest())
