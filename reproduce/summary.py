"""Shareable study tables. No patch, task content, credentials or observations."""

import json
from zipfile import ZipFile, ZIP_DEFLATED
from study_io import read, put
from study import OUT


def summarize(root):
    protocol = read(root / "protocol.json")
    status = {}
    tables = {}
    for name in protocol["profiles"]:
        raw = root / name / "collection.json"
        status[name + "/collection"] = "missing"
        if raw.exists():
            rows = read(raw)
            status[name + "/collection"] = (
                "complete"
                if len(rows) == 3 * len(protocol["tasks"])
                and not any(r["missing"] for r in rows)
                else "incomplete"
            )
            tables[name + "/collection.json"] = json.dumps(rows)
        for mode in ("extract-traces", "analyze-traces"):
            traces = root / "analysis" / mode / name / "traces.csv"
            if traces.exists():
                tables[name + "/" + mode + ".csv"] = traces.read_text(encoding="utf8")
        folder = root / "analysis" / name
        if not (folder / "manifest.json").exists():
            status[name] = "missing"
            continue
        manifest = read(folder / "manifest.json")
        status[name] = (
            "incomplete"
            if manifest["incomplete"] or manifest["tasks"] != protocol["tasks"]
            else "complete"
        )
        tables[name + "/metrics.csv"] = (folder / "metrics.csv").read_text(
            encoding="utf8"
        )
        tables[name + "/answers.csv"] = (folder / "answers.csv").read_text(
            encoding="utf8"
        )
    for part in [
        "swe/results.json",
        "swe/official.json",
        "ble/ble.json",
        "linux/summary.json",
        "web/platform.json",
        "windows/platform.json",
        "macos/platform.json",
    ]:
        path = root / part
        status[part] = "missing"
        if not path.exists():
            continue
        data = read(path)
        if part.startswith("ble"):
            tables[part] = json.dumps(
                [{k: v for k, v in r.items() if k != "error"} for r in data]
            )
            ok = bool(data) and all(r["status"] == "audited" for r in data)
        elif part.startswith("swe"):
            tables[part] = json.dumps(
                [
                    {
                        k: v
                        for k, v in row.items()
                        if k
                        in {
                            "taskId",
                            "task",
                            "arm",
                            "officialScore",
                            "picidaeVerdict",
                            "oracleHashSealed",
                            "roundsUsed",
                            "diffBytes",
                            "reward",
                        }
                    }
                    for row in data
                ]
            )
            ok = len(data) == 27
        else:
            rows = data["results"]
            tables[part] = json.dumps(
                [{k: v for k, v in r.items() if k != "trials"} for r in rows]
            )
            ok = len(rows) == (
                8 if part.startswith(("linux", "web")) else 3
            ) and not any(r.get("errors") or r.get("exit") for r in rows)
        status[part] = "complete" if ok else "incomplete"
    for mode in ["benchmark"]:
        folder = root / ("rsi-" + mode)
        for name in ["metrics.json", "coverage.json"]:
            if (folder / name).exists():
                tables[folder.name + "/" + name] = (folder / name).read_text(
                    encoding="utf8"
                )
        if (folder / "metrics.json").exists():
            rows = read(folder / "metrics.json")
            status["rsi-" + mode] = (
                "complete"
                if {r["model"] for r in rows if r["split"] == "new_task"}
                == {"primary", "alternate"}
                else "partial"
            )
    if (folder / "pending.json").exists() and read(folder / "pending.json"):
        status["rsi-benchmark"] = "waiting_labels"
    status.setdefault("rsi-benchmark", "missing")
    put(root / "status.json", status)
    with ZipFile(root / "study.zip", "w", ZIP_DEFLATED) as z:
        z.write(root / "status.json", "status.json")
        z.write(root / "protocol.json", "protocol.json")
        for name, content in tables.items():
            z.writestr(name, content)
    print(root / "study.zip", json.dumps(status, indent=2))
    return status


if __name__ == "__main__":
    summarize(OUT)
