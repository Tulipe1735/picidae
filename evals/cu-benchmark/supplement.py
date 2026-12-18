"""Collect or independently re-score the supplementary desktop archives."""
import argparse
import hashlib
import itertools
import json
import math
import statistics
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ARCHIVE = HERE.parents[1] / "results/cu-benchmark/supplement"
ARCHIVED_MAIN = HERE.parents[1] / "results/cu-benchmark/trials.jsonl"
PLANS = {p.stem: json.loads(p.read_text()) for p in (HERE / "plans").glob("*.json")}
ARMS = {2: "CU0", 4: "CU1", 5: "CU2", 3: "CU3", 6: "pixel"}
STACKS = ["A3", "B1", "B5", "C1"]
PHASES = ["early", "mid", "commit"]
MODELS = ["terra", "qwen"]


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def collect(directories):
    rows = []
    for folder in directories:
        for path in sorted(folder.glob("*.json")):
            row = json.loads(path.read_text())
            if "phase" not in row:
                frames = folder / "frames" / path.stem
                row["frames"] = {p.name: sha(p.read_bytes()) for p in sorted(frames.glob("*.png"))}
                assert row["frames"], path
                if "variant" in row:
                    assert "final.png" in row["frames"], path
                    if row.get("error") != "model HTTP 429":
                        assert len(row["frames"]) == len(row["calls"]) + 1 + ("drained" in row), path
            rows.append(row)
    return rows


def check_matrix(rows):
    keys = set(itertools.product(MODELS, [2, 3, 4, 5], PLANS, ["clean", "mutant"]))
    keys.update(("terra", 6, task, variant) for task in PLANS if task.startswith("A")
                for variant in ("clean", "mutant"))
    valid = []
    quota_blocked = []
    for row in rows:
        model, arm, task, variant = (row[k] for k in ("provider", "arm", "id", "variant"))
        keys.remove((model, arm, task, variant))
        assert PLANS[task]["hash"] == row["hash"]
        assert row["sent"] - len(row["received"]) == row["lost"]
        assert row["verdict"] in ("PASS", "FAIL", "BLOCKED")
        if row.get("error") == "model HTTP 429":
            assert model == "terra" and row["verdict"] == "BLOCKED"
            quota_blocked.append(dict(id=task, variant=variant, arm=ARMS[arm], armCode=arm))
            continue
        if row["verdict"] != "BLOCKED":
            assert row["check"]["status"] == row["verdict"]
        for call in row["calls"]:
            assert call["mode"] == "locate" and call["input"] > 0 and call["answer"]
        if arm in (5, 6):
            assert all(t["tier"] == 2 and t["route"] == "vision" for t in row["trace"])
        if arm == 6:
            assert all(t.get("track") in (None, "x11_pixel") for t in row["trace"])
        if arm == 4:
            assert len(row["trace"]) == len(row["calls"])
            for t, call in zip(row["trace"], row["calls"]):
                for axis, size, origin in [("x", "width", "left"), ("y", "height", "top")]:
                    point = call["answer"][axis] * t[size] // 1000
                    assert t["point"][axis] == point and t["screen"][axis] == t[origin] + point
        valid.append(row)
    assert not keys, sorted(keys)
    # Qwen must be 100% complete; Terra must be 100% complete on A1-A5 (incl. arm 6), B1-B5, and C1-C2.
    assert not [q for q in quota_blocked if q["id"][0] in ("A", "B") or q["id"] in ("C1", "C2")]
    return valid, sorted(quota_blocked, key=lambda q: (q["id"], q["variant"], q["armCode"]))


def totals(rows):
    tasks = sorted({r["id"] for r in rows})
    passed = {r["id"] for r in rows if r["variant"] == "clean" and r["verdict"] == "PASS"}
    clean_ids = {r["id"] for r in rows if r["variant"] == "clean"}
    detected = {r["id"] for r in rows if r["variant"] == "mutant" and r["verdict"] == "FAIL"}
    mutant_ids = {r["id"] for r in rows if r["variant"] == "mutant"}
    calls = [c for r in rows for c in r["calls"]]
    times = [r["ms"] for r in rows]
    tracks = Counter((str(t["tier"]) + "-" + t["track"]) for r in rows for t in r["trace"]
                     if t.get("decision") == "dispatched")
    return dict(n=len(rows), tasks=len(tasks), cleanN=len(clean_ids), mutantN=len(mutant_ids),
                clean=len(passed), recall=len(detected), paired=len(passed & detected),
                cleanMiss=sorted(clean_ids - passed),
                blocked=sum(r["verdict"] == "BLOCKED" for r in rows), calls=len(calls),
                inputs=sum(c["input"] for c in calls), modelMs=sum(c["ms"] for c in calls),
                ms=sum(times), median=statistics.median(times), mean=statistics.mean(times),
                lost=sum(r["lost"] for r in rows), sent=sum(r["sent"] for r in rows),
                focus=sum(r["focus"] for r in rows), tracks=dict(sorted(tracks.items())))


def ablation(rows):
    valid, quota_blocked = check_matrix(rows)
    stats = {}
    for model in MODELS:
        subsets = [
            ("ABC", lambda r: True),
            ("AB", lambda r: r["id"][0] in "AB"),
            ("A", lambda r: r["id"][0] == "A"),
            ("B", lambda r: r["id"][0] == "B"),
            ("C", lambda r: r["id"][0] == "C"),
            ("C12", lambda r: r["id"] in ("C1", "C2")),
            ("AC", lambda r: r["id"][0] in "AC"),
        ]
        for subset, pred in subsets:
            for arm, label in ARMS.items():
                part = [r for r in valid if r["provider"] == model and pred(r) and r["arm"] == arm]
                if part and (arm != 6 or subset == "A"):
                    stats[f"{model}-{subset}-{label}"] = totals(part)
    # Cross-verify archived Terra CU0 (arm 2) & CU3 (arm 3) from results/cu-benchmark/trials.jsonl
    archived = [json.loads(line) for line in ARCHIVED_MAIN.read_text().splitlines()]
    archived_stats = {}
    for subset, pred in [("ABC", lambda r: True), ("A", lambda r: r["id"][0] == "A"),
                         ("B", lambda r: r["id"][0] == "B"), ("C", lambda r: r["id"][0] == "C")]:
        for arm in (2, 3):
            part = [r for r in archived if r["provider"] == "terra" and r["arm"] == arm and pred(r)]
            archived_stats[f"terra-archived-{subset}-{ARMS[arm]}"] = totals(part)
    return stats, quota_blocked, archived_stats


def upper(k, n):
    # Invert P_p(X <= k) = .025 for the upper endpoint of a two-sided 95% interval.
    if k == n:
        return 1.0
    lo, hi = 0.0, 1.0
    for _ in range(80):
        p = (lo + hi) / 2
        tail = sum(math.comb(n, i) * p ** i * (1 - p) ** (n - i) for i in range(k + 1))
        if tail > 0.025:
            lo = p
        else:
            hi = p
    return hi


def latency(times):
    times = sorted(times)
    return {"n": len(times), **{f"p{q}": times[math.ceil(q * len(times) / 100) - 1]
                               for q in (50, 95, 99) if times}}


def probes(rows):
    keys = set(itertools.product(STACKS, PHASES, range(4), ["CU0", "CU3"]))
    schedules = {}
    for r in rows:
        key = r["id"], r["phase"], r["rep"]
        keys.remove((*key, r["arm"]))
        params = [r[k] for k in ("seed", "first", "jitter", "offset", "move", "control", "before")]
        assert schedules.setdefault(key, params) == params and r["control"] == (r["rep"] == 3)
        assert PLANS[r["id"]]["hash"] == r["hash"]
        assert r["changed"] == (r["before"] != r["after"])
        if r["control"]:
            assert r["falseAbort"] == (not r["dispatched"])
        else:
            assert r["misdispatch"] == (r["dispatched"] or r["changed"])
            assert r["unconfirmed"] == (not r["dispatched"] and r["error"] != "User takeover")
    assert not keys, sorted(keys)
    stats = {}
    for arm in ("CU0", "CU3"):
        for group in ["all", *STACKS, *PHASES]:
            part = [r for r in rows if r["arm"] == arm and group in ("all", r["id"], r["phase"])]
            trials = [r for r in part if not r["control"]]
            controls = [r for r in part if r["control"]]
            errors = sum(r["misdispatch"] for r in trials)
            worst = sum(r["misdispatch"] or r["unconfirmed"] for r in trials)
            false = sum(r["falseAbort"] for r in controls)
            stats[f"{arm}-{group}"] = dict(
                n=len(trials), errors=errors, upper=upper(errors, len(trials)),
                changed=sum(r["changed"] for r in trials), conservative=worst, worstUpper=upper(worst, len(trials)),
                abortMs=latency(r["abortMs"] for r in trials if "abortMs" in r),
                explicitMs=latency(r["preemptMs"] for r in trials if "preemptMs" in r),
                controls=len(controls), falseAbort=false, falseUpper=upper(false, len(controls)),
                controlChanges=sum(r["changed"] for r in controls),
                calls=sum(len(r["calls"]) for r in part))
    return stats


def compatibility(rows):
    keys = set(itertools.product(("arithmetic", "mate", "tabs", "edit"), ("semantic", "vision", "pixel", "core")))
    keys.update(("arithmetic", name) for name in ("manual", "replay-vision", "replay-pixel", "replay-core"))
    results = {}
    for r in rows:
        keys.remove((r["task"], r["mode"]))
        observed = [o["actual"] for o in r["observations"]]
        verdict = "BLOCKED" if r.get("error") else "PASS" if r["expected"] == observed else "FAIL"
        assert verdict == r["verdict"] and r["sent"] - len(r["received"]) == r["lost"]
        results[r["task"] + "-" + r["mode"]] = dict(
            verdict=verdict, actual=observed, lost=r["lost"], sent=r["sent"], focus=r["focus"],
            calls=len(r["calls"]), tracks=dict(sorted(Counter(t.get("track", "blocked") for t in r["trace"]).items())))
    assert not keys, sorted(keys)
    return results


def drain_check(rows):
    out = {}
    for r in rows:
        key = f"{r['provider']}-{r['id']}-{r['variant']}-{ARMS[r['arm']]}"
        assert r["focus"] == 0 and r["drained"]["focus"] == 0
        assert len(r["drained"]["received"]) == r["sent"]
        out[key] = dict(verdict=r["verdict"], sent=r["sent"], immediateLost=r["lost"],
                        drainedReceived=len(r["drained"]["received"]), focus=r["focus"])
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, default=ARCHIVE)
    parser.add_argument("--collect", nargs=5, type=Path, metavar=("TERRA", "QWEN", "STRESS", "REAL", "DRAIN"))
    args = parser.parse_args()
    if args.collect:
        terra, qwen, stress, apps, drain = args.collect
        data = {
            "ablation": collect([terra, qwen]),
            "stress": collect([stress]),
            "apps": collect([apps]),
            "drain": collect([drain]),
        }
    else:
        data = {name: [json.loads(line) for line in (args.archive / (name + ".jsonl")).read_text().splitlines()]
                for name in ("ablation", "stress", "apps", "drain")}
    assert len(PLANS) == 15
    for p in PLANS.values():
        assert sha(compact(p["plan"]).encode()) == p["hash"]
    ablation_stats, quota_blocked, archived_stats = ablation(data["ablation"])
    summary = dict(
        ablation=ablation_stats,
        quotaBlocked=quota_blocked,
        archivedTerra=archived_stats,
        stress=probes(data["stress"]),
        apps=compatibility(data["apps"]),
        drain=drain_check(data["drain"]),
    )
    if args.collect:
        args.archive.mkdir(parents=True, exist_ok=True)
        for name, rows in data.items():
            (args.archive / (name + ".jsonl")).write_text("".join(compact(r) + "\n" for r in rows))
        (args.archive / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    else:
        assert summary == json.loads((args.archive / "summary.json").read_text()), "Stale summary"
    for key, row in summary["ablation"].items():
        if key.startswith("qwen-ABC-") or key.startswith("terra-AB-") or key.startswith("terra-C12-"):
            print(key, compact(row))
    print("quotaBlocked", len(summary["quotaBlocked"]))
    for arm in ("CU0-all", "CU3-all"):
        print(arm, compact(summary["stress"][arm]))
    print("Validated", {name: len(rows) for name, rows in data.items()})


if __name__ == "__main__":
    main()
