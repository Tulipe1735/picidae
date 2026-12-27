"""Audit only the three OSWorld v2.1 archives reviewed by BLE. Never execute archived actions."""

import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import sys
from zipfile import ZipFile

from official import WORLD, HERE
from study_io import put, read

sys.path[:0] = [str(HERE.parent / "evals/osworld-v2"), str(WORLD)]
from run_osworld_v2_30 import verify
from trajectory import judge_trace

REPO = "xlangai/osworld2.0-trajectory"
REV = "a9cd5b050c26012f21515b227d6b9c7af728a8f0"
FILES = [
    "v2.1-gpt_6-astra-max.zip",
    "v2.1-muse_spark_1.2-1015-merged-105tasks.zip",
    "v2.1-muse_spark_1.3-1015-merged-106tasks.zip",
]


def load(z, name, limit=32000000):
    if z.getinfo(name).file_size > limit:
        raise ValueError("Oversized trace member")
    return z.read(name)


def index(z, tasks):
    for name in z.namelist():
        path = PurePosixPath(name)
        if path.name != "traj.jsonl":
            continue
        for parent in reversed(path.parts[:-1]):
            m = re.fullmatch(r"(?:task[_-]?)?(\d{1,3})", parent)
            if m and m[1].zfill(3) in tasks:
                yield m[1].zfill(3), path.parent.as_posix()
                break


def prepare(z, base, d, intent):
    from PIL import Image

    trace = d / "trajectory"
    snap = d / "snapshot"
    trace.mkdir(parents=True, exist_ok=True)
    snap.mkdir(exist_ok=True)
    entries = [
        json.loads(line)
        for line in load(z, base + "/traj.jsonl", 128000000).splitlines()
        if line.strip()
    ]
    frames = [i for i, r in enumerate(entries) if r.get("screenshot_file")]
    sample = (
        {frames[round(k * (len(frames) - 1) / 5)] for k in range(6)}
        if frames
        else set()
    )
    rows = []
    for i, r in enumerate(entries):
        item = dict(step=i + 1, action=r.get("action", r.get("response", "")))
        if i in sample:
            key = base + "/" + Path(r["screenshot_file"]).name
            if key in z.NameToInfo:
                with Image.open(io.BytesIO(load(z, key))) as image:
                    item["frame"] = f"frame-{i}.png"
                    image.save(trace / item["frame"])
                    if i == frames[-1]:
                        image.save(snap / "explore-0.png")
        rows.append(item)
    put(trace / "actions.json", dict(intent=intent, actions=rows))
    put(
        snap / "evidence.json",
        dict(files=[], windows=[], coverage="last recorded screenshot only"),
    )
    return rows


def run(out, tasks):
    os.environ["OSWORLD_BENCHMARK_RELEASE"] = "osworld-v2.1"
    from task_loader import load_task_from_file
    from huggingface_hub import hf_hub_download

    out.mkdir(parents=True, exist_ok=True)
    config = dict(
        endpoint=os.environ["PICIDAE_ENDPOINT"],
        verifier_model=os.getenv("PICIDAE_VERIFIER_MODEL")
        or os.environ["PICIDAE_MODEL"],
        audit_model=os.getenv("PICIDAE_AUDIT_MODEL"),
    )
    summary = []
    for archive in FILES:
        path = hf_hub_download(
            REPO, archive, repo_type="dataset", revision=REV, local_files_only=True
        )
        with ZipFile(path) as z:
            seen = set()
            for task, base in index(z, tasks):
                seen.add(task)
                ident = hashlib.sha256(
                    (REV + archive + base + json.dumps(config, sort_keys=True)).encode()
                ).hexdigest()
                d = out / task / ident
                row = dict(
                    task=task,
                    archive=archive,
                    base=base,
                    revision=REV,
                    attempt=ident,
                    status="incomplete",
                )
                if (d / "summary.json").exists():
                    summary.append(read(d / "summary.json"))
                    continue
                try:
                    intent = load_task_from_file(
                        str(WORLD / f"evaluation_examples/task_class/task_{task}.py")
                    ).instruction
                    prepare(z, base, d, intent)
                    if not (d / "snapshot/explore-0.png").exists():
                        raise ValueError("Missing last screenshot")
                    score = float(load(z, base + "/result.txt", 1024).strip())
                    audit = judge_trace(d, config)
                    result = verify(intent, d, config, snapshot="snapshot")
                    put(d / "audit.json", dict(trace=audit, verifier=result))
                    if "ERROR" in (audit["verdict"], result["verdict"]):
                        raise ValueError("Auditor or verifier unavailable")
                    row.update(
                        status="audited",
                        score=score,
                        trajectory=audit["verdict"],
                        picidae=result["verdict"],
                    )
                    put(d / "summary.json", row)
                except Exception as exc:
                    row["error"] = type(exc).__name__ + ": " + str(exc)[:240]
                summary.append(row)
                put(out / "ble.json", summary)
            summary.extend(
                dict(archive=archive, task=t, status="missing")
                for t in sorted(set(tasks) - seen)
            )
            put(out / "ble.json", summary)
    if any(r["status"] == "incomplete" for r in summary) or not any(
        r["status"] == "audited" for r in summary
    ):
        raise SystemExit("BLE audit incomplete. Inspect ble.json and rerun")


if __name__ == "__main__":
    if "--fetch" in sys.argv:
        from huggingface_hub import hf_hub_download

        for archive in FILES:
            hf_hub_download(REPO, archive, repo_type="dataset", revision=REV)
        sys.exit()
    run(Path(os.environ["OUT"]).resolve(), read(Path(os.environ["SUBSET"]))["tasks"])
