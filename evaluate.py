"""Offline replay. No production CI changes and no external dependencies."""
import argparse
import json
from itertools import combinations
from pathlib import Path
from policy import select

PILOT = Path(__file__).parent / "fixtures" / "pilot.json"


def cost(checks, plan):
    return sum(checks[k]["cost"] for k in plan)


def feasible(checks, case, plan):
    if not set(case["must"]) <= plan <= checks.keys():
        return False
    verified = {r for key in plan for r in checks[key]["covers"]}
    return set(case["requires"]) <= verified


def optimal(checks, case):
    required = set(case["must"])
    optional = sorted(checks.keys() - required)
    if len(optional) > 18:
        raise ValueError("Exact solver is for small instances only. Use --mode greedy.")
    candidates = (required.union(sub) for n in range(len(optional) + 1)
                  for sub in combinations(optional, n))
    return min((p for p in candidates if feasible(checks, case, p)),
               key=lambda p: cost(checks, p), default=None)


def replay(data, mode):
    checks = data["checks"]
    if any(type(v["cost"]) is not int or v["cost"] < 0 for v in checks.values()):
        raise ValueError("Costs must be nonnegative integers")
    rows = []
    for raw in data["cases"]:
        if not set(raw["fail"] + raw["must"]) <= checks.keys():
            raise ValueError("Unknown test in fail/must")
        # Reconstruct features before selection. Never pass the results or case ID.
        features = json.loads(json.dumps({k: raw[k] for k in ("summary", "must", "requires")}))
        if mode == "full":
            plan = set(checks)
        elif mode == "exact":
            plan = optimal(checks, features)
        elif mode == "greedy":
            plan = select(json.loads(json.dumps(checks)), json.loads(json.dumps(features)))
        else:
            raise ValueError("Unknown mode")
        if plan is None or not feasible(checks, features, set(plan)):
            raise ValueError("No valid plan for " + raw["id"] + ". Escalate to review.")
        plan = set(plan)
        status = "caught" if plan.intersection(raw["fail"]) else ("missed" if raw["fail"] else "clean")
        rows.append(dict(pr=raw["id"], plan=sorted(plan), cost=cost(checks, plan), status=status))
    failures = sum(row["status"] != "clean" for row in rows)
    caught = sum(row["status"] == "caught" for row in rows)
    return dict(mode=mode, cost=sum(row["cost"] for row in rows), caught=caught,
                failing_prs=failures, recall=caught / failures if failures else None, rows=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, default=PILOT)
    parser.add_argument("--mode", choices=["all","full","exact","greedy"], default="all")
    args = parser.parse_args()
    data = json.loads(args.data.read_text(encoding="utf8"))
    modes = ["full","exact","greedy"] if args.mode == "all" else [args.mode]
    print(json.dumps([replay(data, mode) for mode in modes], indent=2))
