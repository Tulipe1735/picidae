"""Check the Web holdout table and paired tests against archived replay records."""
import json
import sys
from pathlib import Path

results = Path(sys.argv[1]) / "results"
expected = {
    "P0": ((10, 0, 0), (11, 11, 8), "0.0078"),
    "P3": ((8, 0, 0), (8, 10, 7), "0.0156"),
}
for protocol, (global_counts, directed_counts, p_value) in expected.items():
    shared = [
        row
        for folder in ("webplus", "webplus2")
        for row in json.loads((results / folder / "summary.json").read_text())[protocol]["rows"]
    ]
    assert len(shared) == 6
    assert all(r["directed"]["joint"] == r["locator"]["joint"] for r in shared)
    assert sum(r["locator"]["joint"] for r in shared) == 3
    for route, counts in (("global", global_counts), ("directed", directed_counts)):
        pairs = [tuple(row[route][key] for key in ("strict", "intact", "joint")) for row in shared]
        for path in sorted((results / protocol.lower()).glob("*.cross.json")):
            if protocol == "P3" and path.stem.split(".")[0] in {"n1", "n2", "n3", "n4", "n5"}:
                continue
            rows = [r for r in json.loads(path.read_text())["rows"]
                    if (r["arm"], r["route"], r["load"]) == ("D", route, "typing")]
            if not rows and protocol == "P3" and path.name in {"dv5.cross.json", "pt13.cross.json"}:
                pairs.append((False, False, False))
                continue
            assert len(rows) == 2, path
            verdict = {r["side"]: r["verdict"] for r in rows}
            detected = verdict["fixed"] == "PASS" and verdict["parent"] == "FAIL"
            intact = all(r["focusLoss"] == r["blur"] == 0 and r["sent"]
                         and r["sent"] == r["received"] for r in rows)
            pairs.append((detected, intact, detected and intact))
        assert len(pairs) == 15
        actual = tuple(map(sum, zip(*pairs)))
        print(protocol, route, actual)
        assert actual == counts
    # With zero global joint successes, all discordant pairs favor directed input.
    assert global_counts[2] == 0
    assert format(2 ** (1 - directed_counts[2]), ".4f") == p_value
