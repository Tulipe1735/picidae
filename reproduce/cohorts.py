"""Freeze candidate partitions by run, before model-based revision."""

from collections import Counter
import hashlib
import json
import os
import subprocess
import uuid
from official import HERE
from study_io import read, put
from study import OUT


def rows_for(root):
    for row in read(root / "outcomes.json"):
        if row["status"] != "graded":
            continue
        attempt = row["attempt"]
        task = row["task"]
        d = root / task / row["arm"] / attempt
        record = read(d / "result.json")
        if not record["verification_complete"] or record.get("phases"):
            continue
        label = row["ground_truth"]
        source = "benchmark:" + attempt
        if label not in ("PASS", "FAIL"):
            continue
        (facts,) = (d / "final-audit/verifier/runs/mcp").glob("job-*/facts.json")
        yield (
            task,
            read(facts.with_name("program.json")),
            dict(id=attempt, source=source, facts=read(facts), ground_truth=label),
        )


def prepare(protocol, dest):
    cases = {}
    programs = {}
    seen = set()
    duplicate = Counter()
    transfer_tasks = set(protocol["tasks"][3::4])
    for name, split in protocol["split"].items():
        for task, program, row in rows_for(OUT / "analysis" / name):
            if task in transfer_tasks and split != "transfer":
                continue
            if program != programs.setdefault(task, program):
                raise ValueError("R0 drift at " + task)
            key = (
                task,
                hashlib.sha256(
                    json.dumps(row["facts"], sort_keys=True).encode()
                ).hexdigest(),
            )
            if key in seen:
                duplicate[task] += 1
                continue
            seen.add(key)
            cases.setdefault(task, []).append(dict(row, split=split))
    counts = {}
    for task in protocol["tasks"]:
        rows = cases.get(task, [])
        splits = Counter(r["split"] for r in rows)
        role = "excluded"
        if task in transfer_tasks and splits["transfer"]:
            role = "transfer"
        elif splits["dev"] and splits["holdout"]:
            role = "train"
        counts[task] = dict(role=role, splits=splits, duplicates=duplicate[task])
        if role != "excluded":
            d = dest / task
            d.mkdir(parents=True, exist_ok=True)
            for name, data in [("R0", programs[task]), ("cases", rows)]:
                path = d / (name + ".json")
                if path.exists() and read(path) != data:
                    raise ValueError("Changed frozen cohort " + task)
                put(path, data)
    put(dest / "coverage.json", counts)
    return counts


def run():
    protocol = read(OUT / "protocol.json")
    dest = OUT / "rsi-benchmark"
    dest.mkdir(exist_ok=True)
    pending = []
    for name in protocol["split"]:
        root = OUT / "analysis" / name
        for row in read(root / "outcomes.json"):
            if not row.get("ground_truth"):
                pending.append(
                    dict(
                        profile=name, **{k: row[k] for k in ("task", "arm", "attempt")}
                    )
                )
    put(dest / "pending.json", pending)
    if pending:
        print("Waiting for benchmark labels. See", dest / "pending.json")
        return
    counts = prepare(protocol, dest)
    train = [t for t in counts if counts[t]["role"] == "train"]
    transfer = [t for t in counts if counts[t]["role"] == "transfer"]
    if not train:
        raise SystemExit(
            "No labeled dev/holdout pairs. See " + str(dest / "coverage.json")
        )
    summary = []
    for arm, model in [
        ("primary", protocol["profiles"]["main"]["verifier"]),
        ("alternate", protocol["profiles"]["verifier2"]["verifier"]),
    ]:
        if not model:
            raise ValueError("Set both verifier models before freezing the study")
        env = dict(os.environ, PICIDAE_MODEL=model)
        lessons = []
        for t in train:
            data = dest / t
            result = data / arm
            if not (result / "scores.json").exists():
                tmp = data / (arm + "-" + uuid.uuid4().hex)
                subprocess.run(
                    ["node", HERE / "rsi.mjs", data, tmp], env=env, check=True
                )
                tmp.rename(result)
            if read(result / "rsi2.json")["revision"]:
                lessons.append(result / "rsi2.json")
            for revision, groups in read(result / "scores.json")["scores"].items():
                for split, rows in groups.items():
                    summary.append(metrics(t, arm, revision, split, rows))
        if lessons:
            for t in transfer:
                target = dest / t
                path = target / (arm + "-transfer.json")
                if not path.exists():
                    subprocess.run(
                        ["node", HERE / "transfer.mjs", target, path, *lessons[:3]],
                        env=env,
                        check=True,
                    )
                for rev in ["before", "after"]:
                    summary.append(metrics(t, arm, rev, "new_task", read(path)[rev]))
        put(dest / "metrics.json", summary)
    if not any(r["split"] == "new_task" for r in summary):
        raise SystemExit(
            "No cross-task evaluation possible. See coverage and accepted revisions"
        )


def metrics(task, model, revision, split, rows):
    return dict(
        task=task,
        model=model,
        revision=revision,
        split=split,
        count=len(rows),
        errors=sum(
            r["verdict"] != r["ground_truth"] and r["verdict"] != "UNKNOWN"
            for r in rows
        ),
        unknown=sum(r["verdict"] == "UNKNOWN" for r in rows),
        correct=sum(r["verdict"] == r["ground_truth"] for r in rows),
        ms=sum(r["elapsedMs"] for r in rows),
    )


if __name__ == "__main__":
    run()
