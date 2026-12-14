"""Search surface for AutoResearch. Inputs exclude outcomes."""
from fractions import Fraction


def select(checks, case):
    """Greedy weighted set cover with deterministic tie breaking."""
    plan = set(case["must"])
    left = set(case["requires"])
    for key in plan:
        left.difference_update(checks[key]["covers"])
    while left:
        gains = {k: len(left.intersection(v["covers"])) for k, v in checks.items()}
        useful = [k for k, gain in gains.items() if gain]
        if not useful:
            return None
        key = min(useful, key=lambda k: (Fraction(checks[k]["cost"], gains[k]), k))
        plan.add(key)
        left.difference_update(checks[key]["covers"])
    return plan
