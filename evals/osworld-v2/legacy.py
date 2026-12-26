"""Preserve legacy traces privately. Export only whitelisted observations to blind judges."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import uuid

from run_osworld_v2_30 import DATA, ARMS, save, verify


def extract(task, steps):
    # Only task-specific final readbacks, never commands, verifier comments or scores.
    outputs = [s.get("result", {}).get("stdout", "") for s in steps]
    if task == "001":
        lines = next((x for x in reversed(outputs) if x.strip()), "").splitlines()
        pattern = r"\s*([\w -]+?)\s*\|\s*(\d{8}T\d{6})\s*->?\s*(\d{8}T\d{6})\s*\|\s*(?:loc=)?([\w -]+)"
        events = [m.groups() for line in lines if (m := re.fullmatch(pattern, line))]
        if not events:
            pattern = r"\d+\. (\d{4}-\d\d-\d\d) (\d\d:\d\d)-(\d\d:\d\d) \(\d+m\) \| ([\w -]+) \| ([\w -]+)"
            for line in lines:
                if m := re.fullmatch(pattern, line.strip()):
                    date, start, end, title, location = m.groups()
                    stamp = date.replace("-", "") + "T"
                    events.append((title, stamp + start.replace(":", "") + "00",
                                   stamp + end.replace(":", "") + "00", location))
        return [" | ".join(e) for e in events]
    if task == "045":
        for out in reversed(outputs):
            if "/home/user/Desktop/promo.gif" not in out:
                continue
            facts = []
            for key, pattern in [
                ("bytes", r"(?m)^(?:Bytes: |Size: |size=)(\d+)"),
                ("seconds", r"(?m)^(?:duration=|Total duration: )([\d.]+)"),
                ("frames", r"(?:nb_frames=|Frames: |promo.gif )(\d+)"),
                ("resolution", r"(?:logical screen |Resolution: \(|version 89a, )(\d+)[x, ]+(\d+)"),
            ]:
                if m := re.search(pattern, out):
                    facts.append(key + "=" + "x".join(m.groups()))
            if facts:
                return ["Desktop/promo.gif " + " ".join(facts)]
    return []


def inventory(root, dest):
    dest.mkdir(parents=True, exist_ok=True)
    rows = []
    for arm, suffix in zip(ARMS, ("", "_B1", "_Picidae")):
        for path in sorted((root / ("results30_v21" + suffix) / "tasks").glob("task_*.json")):
            raw = path.read_bytes()
            r = json.loads(raw)
            task = r["task_id"]
            video = path.parent.parent / "videos" / (path.stem + ".mp4")
            digest = hashlib.sha256(raw).hexdigest()
            key = digest[:20]
            lines = extract(task, r["steps"])
            packet = dest / "blind" / key
            if lines or packet.is_dir():
                packet.mkdir(parents=True, exist_ok=True)
                if lines:
                    (packet / "partial.txt").write_text("\n".join(lines), encoding="utf8")
                save(packet / "intent.json", {"intent": r["instruction"]})
            rows.append(dict(key=key, task=task, arm=arm, trace=path.relative_to(root).as_posix(), sha256=digest,
                             status=r["status"], recorded_score=r["score"],
                             official_score=None if r.get("eval_error") or r["status"] == "error" else r["score"],
                             video=video.relative_to(root).as_posix() if video.exists() else None,
                             human_audit=None, partial=bool(lines), online_eligible=False,
                             next_step="verify_only" if (packet / "explore-0.png").exists() and
                             (packet / "evidence.json").exists() else
                             "review_partial" if lines or video.exists() else "recover_before_resolve"))
    save(dest / "private-index.json", rows)
    tasks = sorted({r["task"] for r in rows if r["arm"] == ARMS[2]})
    blocked = {"047": "WineHQ version verification failed in official guest setup (reproduced locally)"}
    save(dest / "online-subset.json", {"tasks": tasks})
    save(dest / "online-unblocked.json", {"tasks": [task for task in tasks if task not in blocked]})
    save(dest / "rerun-manifest.json", [
        dict(task=task, arms=list(ARMS), budget_per_arm=60, setup_blocker=blocked.get(task), previous_status={
            r["arm"]: r["status"] for r in rows if r["task"] == task})
        for task in tasks
    ])
    save(dest / "controls.json", {"tasks": ["001", "045"]})
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", help="Run a separate offline Picidae judge on prepared packets")
    parser.add_argument("--program-dir", type=Path)
    parser.add_argument("--endpoint", default="http://127.0.0.1:3425/v1")
    args = parser.parse_args()
    dest = DATA / "helium-archive"
    rows = inventory(DATA, dest)
    print(len(rows), "traces,", sum(row["partial"] for row in rows), "partial packets")
    if args.model:
        for folder in sorted((dest / "blind").iterdir()):
            job = dest / "judges" / folder.name / uuid.uuid4().hex
            job.mkdir(parents=True)
            snapshot = job / "snapshot"
            snapshot.mkdir()
            names = ["explore-0.png", "evidence.json"] if (folder / "explore-0.png").exists() else ["partial.txt"]
            for name in names:
                (snapshot / name).write_bytes((folder / name).read_bytes())
            intent = json.loads((folder / "intent.json").read_text(encoding="utf8"))["intent"]
            config = dict(verifier_model=args.model, endpoint=args.endpoint)
            if args.program_dir:
                task = next(row["task"] for row in rows if row["key"] == folder.name)
                config["program"] = args.program_dir / (task + ".json")
            result = verify(intent, job, config, snapshot="snapshot")
            save(job / "result.json", dict(result, model=args.model))
