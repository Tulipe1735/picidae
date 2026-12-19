"""Validate a complete matrix and compute paired and unpaired results (stdlib only)."""

import argparse
import hashlib
import itertools
import json
from collections import Counter
from pathlib import Path
from statistics import mean, median

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TASKS = json.loads((HERE / "intents.json").read_text())
MODELS = {"qwen": "qwen3-vl:8b", "terra": "codex/gpt-6.1-terra"}
PROBES = ["A3", "B1", "B5", "C1"]
ARMS = {1: "闭环", 2: "全局", 3: "完整"}


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def key(row):
    return f"{row['provider']}-{row['id']}-{row['variant']}-{row['arm']}"


def plans():
    frozen = {}
    for task, intent in TASKS.items():
        f = json.loads((HERE / "plans" / (task + ".json")).read_text())
        plan = f["plan"]
        assert hashlib.sha256(compact(plan).encode()).hexdigest() == f["hash"]
        assert plan["intent"] == intent
        assert len(plan["cases"]) == 1
        case = plan["cases"][0]
        assert case["checks"] == [{"kind": "appears", "expected": intent.split('"')[1], "target": ""}]
        assert case["trigger"] == intent.split(". ")[0] + "."
        assert f["source"] and hashlib.sha256(f["source"].encode()).hexdigest() == plan["snapshot"]
        assert [e["event"] for e in f["events"]][:3] == ["goals", "intent", "search"]
        frozen[task] = f
    return frozen


def validate(rows, frozen, probe):
    ids = PROBES if probe else TASKS
    variants = ["clean"] if probe else ["clean", "mutant"]
    expected = {"-".join(map(str, entry)) for entry in itertools.product(MODELS, ids, variants, ARMS)}
    actual = {key(r) for r in rows}
    if expected != actual or len(rows) != len(expected):
        raise ValueError(
            f"Incomplete or duplicate matrix. Missing {sorted(expected - actual)}, extra {sorted(actual - expected)}"
        )
    for r in rows:
        name, arm = key(r), r["arm"]
        assert r["ms"] > 0 and r["sent"] - len(r["received"]) == r["lost"] >= 0, name
        assert ("probe" in r) == probe
        if probe:
            assert r["probe"]["misdispatch"] == (r["verdict"] == "DISPATCHED")
            assert r["probe"]["misdispatch"] or r.get("error") == "User takeover"
        else:
            assert r["verdict"] in ("FAIL", "PASS", "BLOCKED", "LIMIT")
        for c in r["calls"]:
            assert c["model"] == MODELS[r["provider"]] == c["served"], name
            assert c["input"] > 0 and c["output"] > 0
            assert set(c["data"]) == ({"intent", "history"} if arm == 1 else {"op", "target"})
        if arm == 1:
            assert "hash" not in r and not r["trace"]
            if not probe and r["verdict"] in ("PASS", "FAIL"):
                assert r["calls"][-1]["answer"]["action"] == r["verdict"]
            continue
        f = frozen[r["id"]]
        assert r["hash"] == f["hash"]
        if probe or r["verdict"] == "BLOCKED":
            continue
        case = f["plan"]["cases"][0]
        assert r["check"]["expected"] == case["checks"][0]["expected"]
        assert r["verdict"] == r["check"]["status"]
        actions = (
            [c["data"] for c in r["calls"]]
            if arm == 2
            else [e for e in r["trace"] if e["decision"] == "dispatched"]
        )
        assert [(e["op"], e["target"]) for e in actions] == [(s["op"], s["target"]) for s in case["steps"]], (
            name
        )
        if arm == 3:
            assert {e["track"] for e in actions} == {
                "A": {"atspi"},
                "B": {"cdp", "x11_pixel"},
                "C": {"x11_pixel"},
            }[r["id"][0]], name
            assert len(r["calls"]) == sum(e["tier"] == 2 for e in r["trace"])


def stats(rows):
    clean = {r["id"] for r in rows if r["variant"] == "clean" and r["verdict"] == "PASS"}
    mutants = [r for r in rows if r["variant"] == "mutant"]
    detected = {r["id"] for r in mutants if r["verdict"] == "FAIL"}
    # Require a nonempty input probe on BOTH runs. Equal lengths alone
    # cannot establish that the foreground app received the intended text.
    safe = clean & detected
    for r in rows:
        if r["focus"] or r["sent"] <= 0 or r["sent"] % 3 or r["received"] != "xyz" * (r["sent"] // 3):
            safe.discard(r["id"])
    calls = [c for r in rows for c in r["calls"]]
    routes = Counter(e["track"] for r in rows for e in r["trace"] if e["decision"] == "dispatched")
    return {
        "n": len(mutants),
        "clean": len(clean),
        "recall": len(detected),
        "paired": len(clean & detected),
        "paired_without_interference": len(safe),
        "false_pass": sum(r["verdict"] == "PASS" for r in mutants),
        "inconclusive": sum(r["verdict"] not in ("PASS", "FAIL") for r in mutants),
        "calls": len(calls),
        "tokens": sum(c["input"] for c in calls),
        "mean_s": mean(r["ms"] for r in rows) / 1000,
        "median_s": median(r["ms"] for r in rows) / 1000,
        "lost": sum(r["lost"] for r in rows),
        "sent": sum(r["sent"] for r in rows),
        "focus": sum(r["focus"] for r in rows),
        "routes": routes,
    }


def review_counts(path, expected):
    labels = ("Visual Rationalization", "Action Workaround", "Verdict Conflict", "Other")
    counts = dict.fromkeys(labels, 0)
    remaining = set(expected)
    for item in json.loads(path.read_text()):
        name, label = item["id"], item["label"]
        if name not in remaining:
            raise ValueError(f"Unknown or duplicate review ID: {name}")
        if label not in labels or not isinstance(item.get("note"), str):
            raise ValueError(f"Invalid review for {name}")
        remaining.remove(name)
        counts[label] += 1
    if remaining:
        raise ValueError(f"Missing reviews: {sorted(remaining)}")
    return counts


def summarize(rows, probes, frozen, out, reviews):
    summary = {}
    lines = [
        "# CU 主实验明细",
        "",
        "每行含相同数量的干净版本和变体。检出、配对检出、假通过和未决均以变体数为分母。时间单位为秒。",
        "",
    ]
    for model, name in MODELS.items():
        lines.extend(
            [
                f"## {name}",
                "",
                "| 类别 | 组别 | 任务数 | Clean 通过 | 检出 | 配对检出 | 假通过 | 未决 | 调用总数 | 输入 token 总数 | 均时 | 中位耗时 | 丢字/发送 | 失焦 |",
                "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
            ]
        )
        for group in ("A", "B", "C", "全部"):
            for arm, label in ARMS.items():
                s = stats(
                    [
                        r
                        for r in rows
                        if r["provider"] == model
                        and r["arm"] == arm
                        and (group == "全部" or r["id"][0] == group)
                    ]
                )
                summary[f"{model}-{group}-{arm}"] = s
                lines.append(
                    f"| {group} | {label} | {s['n']} | {s['clean']} | {s['recall']} | {s['paired']} | "
                    f"{s['false_pass']} | {s['inconclusive']} | {s['calls']} | {s['tokens']} | "
                    f"{s['mean_s']:.2f} | {s['median_s']:.2f} | {s['lost']}/{s['sent']} | {s['focus']} |"
                )
        lines.extend(["", "事后联合指标要求配对检出，且两次运行均发送非空探针、逐字收到全部 xyz、记录到零失焦。", ""])
        for arm, label in ARMS.items():
            s = summary[f"{model}-全部-{arm}"]
            lines.append(f"- {label}组无干扰配对检出 {s['paired_without_interference']}/{s['n']}。")
        lines.extend(["", "完整组按已派发动作统计路径。接管探针与主试次分开执行。", ""])
        for group in "ABC":
            routes = summary[f"{model}-{group}-3"]["routes"]
            lines.append(
                f"- {group} 类有 {routes['atspi']} 次 AT-SPI、{routes['cdp']} 次 CDP、{routes['x11_pixel']} 次 X11 像素派发。"
            )
        for arm, label in ARMS.items():
            hits = [
                r["id"]
                for r in probes
                if r["provider"] == model and r["arm"] == arm and r["probe"]["misdispatch"]
            ]
            lines.append(
                f"- {label}组接管后误派发 {len(hits)}/{len(PROBES)} 次，涉及 {', '.join(hits) or '无'}。"
            )
        lines.append("")
    cost = Counter()
    for f in frozen.values():
        cost.update(f["usage"])
    lines.append(
        f"一次性冻结计划共 {cost['calls']} 次模型调用，输入 {cost['inputTokens']} token，调用时间合计 {cost['elapsedMs'] / 1000:.2f} 秒。"
    )
    if reviews is not None:
        lines.extend(
            [
                "",
                "## 假通过人工复核",
                "",
                f"[人工记录](human-review.json)覆盖全部 {sum(reviews.values())} 个假通过。标签仅用于归因，不改变试次判决。",
                "",
            ]
        )
        lines.extend(f"- {label} 共 {count} 次" for label, count in reviews.items())
    (out / "metrics.md").write_text("\n".join(lines) + "\n")
    (out / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--collect", nargs=2, metavar=("MAIN", "PROBES"), type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "results/cu-benchmark")
    args = parser.parse_args()
    review = args.out / "human-review.json"
    if args.collect and review.exists():
        parser.error("Use a fresh directory for new trials to avoid reusing human labels from another run")
    frozen = plans()
    groups = []
    for i, name in enumerate(("trials", "takeover")):
        if args.collect:
            folder = args.collect[i]
            rows = [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]
            for r in rows:
                path = folder / "frames" / key(r) / "final.png"
                r["finalSha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
        else:
            rows = [json.loads(line) for line in (args.out / (name + ".jsonl")).read_text().splitlines()]
        validate(rows, frozen, bool(i))
        groups.append(rows)
    args.out.mkdir(parents=True, exist_ok=True)
    if args.collect:
        for name, rows in zip(("trials", "takeover"), groups):
            (args.out / (name + ".jsonl")).write_text("".join(compact(r) + "\n" for r in rows))
    false_passes = [key(r) for r in groups[0] if r["variant"] == "mutant" and r["verdict"] == "PASS"]
    counts = review_counts(review, false_passes) if review.exists() else None
    summarize(*groups, frozen, args.out, counts)
    if counts is not None:
        print("Validated human reviews", counts)
    else:
        for name in false_passes:
            print("Review", name)


if __name__ == "__main__":
    main()
