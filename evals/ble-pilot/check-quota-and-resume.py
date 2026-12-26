#!/usr/bin/env python3
"""Inspect all 3 OSWorld 2.1 VM arms for quota-corrupted tasks."""
import json
from pathlib import Path

ARMS = [
    ("B0", Path("runs/osworld-v2/results30_v21/tasks")),
    ("B1", Path("runs/osworld-v2/results30_v21_B1/tasks")),
    ("Picidae", Path("runs/osworld-v2/results30_v21_Picidae/tasks")),
]

for name, d in ARMS:
    print(f"=== {name} ===")
    if not d.exists():
        print("  (missing)")
        continue
    for f in sorted(d.glob("task_*.json")):
        j = json.loads(f.read_text(encoding="utf-8"))
        errs = [str(s.get("plan_error", "")) for s in j.get("steps", []) if s.get("plan_error")]
        err_top = str(j.get("error", ""))
        quota_hits = [e for e in errs + [err_top] if any(k in e.lower() for k in ("429", "quota", "rate", "magpie", "resource_exhausted", "connection"))]
        flag = f"QUOTA_CORRUPTED({len(quota_hits)})" if len(quota_hits) >= 3 or (err_top and "Magpie" in err_top) else "ok"
        print(f"  {f.name}: score={j.get('score')} status={j.get('status')} steps={j.get('steps_used')} plan_errs={len(errs)} [{flag}] {err_top[:60]}")
