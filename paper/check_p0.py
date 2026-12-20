"""Recompute the P0 typing rows from a Picidae checkout at 7cf0ffa."""
import json
import sys
from pathlib import Path

root = Path(sys.argv[1]) / "results" / "p0"
files = sorted(root.glob("*.cross.json"))
assert len(files) == 9
for arm in ("D", "V"):
    for route, expected in (("global", (5, 0, 0)), ("directed", (6, 8, 5))):
        pairs = []
        for path in files:
            rows = [r for r in json.loads(path.read_text())["rows"]
                    if (r["arm"], r["route"], r["load"]) == (arm, route, "typing")]
            assert len(rows) == 2
            verdict = {r["side"]: r["verdict"] for r in rows}
            detected = verdict["fixed"] == "PASS" and verdict["parent"] == "FAIL"
            intact = all(r["focusLoss"] == r["blur"] == 0 and r["sent"]
                         and r["sent"] == r["received"] for r in rows)
            pairs.append((detected, intact, detected and intact))
        actual = tuple(map(sum, zip(*pairs)))
        print(arm, route, actual)
        assert actual == expected
