"""Freeze one task's observed candidate facts and declared benchmark labels."""
import argparse
import json
import shutil
from pathlib import Path

def read(path):
    return json.loads(path.read_text(encoding="utf8"))

parser = argparse.ArgumentParser()
parser.add_argument("assignment",type=Path)
parser.add_argument("out",type=Path)
args=parser.parse_args()
rows=[]
program=None
for entry in read(args.assignment):
    root=Path(entry["run"])
    key=(entry["task"],entry["arm"],entry["attempt"])
    matches=[r for r in read(root/"outcomes.json") if (r["task"],r["arm"],r["attempt"])==key]
    if len(matches)!=1 or matches[0]["ground_truth"] not in ("PASS","FAIL"):
        parser.error(f"Missing unique declared truth: {key}")
    task,arm,attempt=key
    folder=root/task/arm/attempt/"final-audit/verifier/runs/mcp"
    facts,=folder.glob("job-*/facts.json")
    pinned=facts.with_name("program.json")
    if program and read(pinned)!=read(program):
        parser.error("Use a common immutable R0 for all answers")
    program=pinned
    rows.append(dict(id=attempt,source=entry["source"],split=entry["split"],facts=read(facts),
                     ground_truth=matches[0]["ground_truth"]))
if not rows or read(program)["revision"]!=0:
    parser.error("Expected R0 observations")
args.out.mkdir(parents=True)
shutil.copyfile(program,args.out/"R0.json")
(args.out/"cases.json").write_text(json.dumps(rows,indent=2),encoding="utf8")
